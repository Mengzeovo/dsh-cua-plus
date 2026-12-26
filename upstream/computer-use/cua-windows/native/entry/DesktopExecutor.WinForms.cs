// Single-step WinForms policy. Still reached only through Selected, PinElement, operation prepare and the input gap.
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

// One request may resolve twice when a prepare frame releases the desktop queue.
internal sealed record WinFormsBinding(WinFormsAction Action, RecipientWatch Watch)
{
    internal int AxTimeout(RequestContext context)
    {
        // Obtaining the live ValuePattern is another RPC. Check again immediately before SetValue.
        if (Action.Attempted)
        {
            DesktopSession.RequireInteractive();
            Action.RequireRecipient(Watch.Current(), ForegroundSite.Read());
            context.Check();
        }
        int budget = Math.Min(context.Config.AxTimeoutMs, context.Config.TimeoutMs - (int)context.Elapsed.TotalMilliseconds);
        if (budget <= 0) throw new NativeFailure("AX_TIMEOUT", "Background operation deadline expired; observe before further input");
        return budget;
    }
}

internal sealed partial class DesktopExecutor
{
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsWindowEnabled(nint window);

    private static (int X, int Y)? CursorPosition() =>
        Win32.GetCursorPos(out var p) ? (p.X, p.Y) : null;

    private static string ControlClass(nint child)
    {
        var name = new StringBuilder(257);
        if (Win32.GetClassName(child, name, name.Capacity) <= 0) throw WinFormsAction.Changed();
        return name.ToString();
    }

    private static WinFormsSite InspectSite(WindowState target, nint child, nint foreground)
    {
        var thread = Win32.GetWindowThreadProcessId(child, out var pid);
        var window = target.Id;
        if (!target.IsCurrent || !WindowState.IsOnScreen(window) || !IsWindowEnabled(window)
            || !Win32.IsChild(window, child) || Win32.GetAncestor(child, 2) != window
            || !Win32.IsWindowVisible(child) || !IsWindowEnabled(child) || pid == Win32.GetCurrentProcessId())
            throw WinFormsAction.Changed();
        var site = new WinFormsSite(window, child, pid, thread, Win32.GetAncestor(child, 1), Win32.GetAncestor(window, 3),
            ControlClass(child), (long)Win32.GetWindowLongPtr(child, -16), ForegroundSite.Read());
        if (!site.Matches(window, target.ProcessId, foreground)) throw WinFormsAction.Changed();
        return site;
    }

    private async Task<ResolvedOperation?> TryWinForms(AppState app, WindowState target, ElementReference element,
        SnapshotPin pin, JsonElement parameters, nint foreground, RequestContext context,
        Func<WindowState?, nint, bool, ActionResult> completed, Action? write)
    {
        try
        {
            // The recipient watch spans both resolutions, including time outside the desktop queue.
            if (foreground == target.Id || element.Element is not ComUiaElement control)
            {
                context.BackgroundControl?.Action.RequireSame(null);
                return null;
            }
            string elementId = String(parameters, "elementId"), snapshotId = String(parameters, "snapshotId");
            if (!elementId.StartsWith("42/", StringComparison.Ordinal) || elementId.IndexOf('/', 3) >= 0) return null;
            bool button = write == null;
            var match = await mta.Invoke<WinFormsSite?>(() =>
            {
                if (!control.SupportsBackgroundAction(button)) return null;
                var child = WinFormsAction.RequireChild(elementId, control.GetLiveRuntimeId(context));
                var name = ControlClass(child);
                if (!WinFormsAction.Supports(name, (long)Win32.GetWindowLongPtr(child, -16), button)) return null;
                // A recognized background target that is disabled, related to the foreground or
                // has changed must stop here. Falling back to UIA could steal focus.
                if (!ReferenceEquals(element.Window, target)) throw WinFormsAction.Changed();
                var site = InspectSite(target, child, foreground);
                if (site.ClassName != name || !WinFormsAction.Supports(site.ClassName, site.Style, button)) throw WinFormsAction.Changed();
                return site;
            }, context.Cancellation);
            context.BackgroundControl?.Action.RequireSame(match);
            if (match is not { } bound) return null;
            var (action, watch) = context.BackgroundControl ??= new WinFormsBinding(new WinFormsAction(bound), await context.Watch(target, bound.Child));
            WinFormsSite Validate()
            {
                Accessibility.RequireSnapshot(app, snapshotId, target.Id);
                target.RequireCurrent(app, context);
                target.RequireControl();
                var owner = DesktopWindows.ResolveWindow(target.Id, context);
                if (owner == null || !app.Owns(owner) || owner.ProcessId != bound.Process
                    || WinFormsAction.RequireChild(elementId, control.GetLiveRuntimeId(context)) != bound.Child
                    || !control.MatchesBackgroundAction(bound.Child, button, context)) throw WinFormsAction.Changed();
                DesktopSession.RequireInteractive();
                return InspectSite(target, bound.Child, foreground);
            }
            void Check()
            {
                if (!watch.Current()) throw WinFormsAction.Changed();
                context.Check();
            }
            return new(async () =>
            {
                try
                {
                    await mta.Invoke(() =>
                    {
#if CUA_FAST_FORM_GUARD
                        bool Click(nint child, uint timeout)
                        {
                            context.FastFormWrite?.Invoke();
                            return WinFormsAction.Click(child, timeout);
                        }
                        action.Perform(Validate, Check, CursorPosition, ForegroundSite.Read, write, Click,
#else
                        action.Perform(Validate, Check, CursorPosition, ForegroundSite.Read, write, WinFormsAction.Click,
#endif
                            context.Config.AxTimeoutMs, () => context.Config.TimeoutMs - (int)context.Elapsed.TotalMilliseconds);
                        return true;
                    }, context.Cancellation);
                }
                catch when (action.Attempted)
                {
                    // No empty-diff reuse or resubmission with the same snapshot after a possible side effect.
                    target.MarkAction();
                    app.RemoveSnapshot(target.Id);
                    throw;
                }
                return completed(target, foreground, true);
            }, ElementSite(app, element, button ? new PointerGesture.Click(1, 0) : new PointerGesture.Move()),
#if CUA_FAST_FORM_GUARD
                pin.Dispose) { BackgroundWinForms = true };
#else
                pin.Dispose);
#endif
        }
        catch { pin.Dispose(); throw; }
    }
}
