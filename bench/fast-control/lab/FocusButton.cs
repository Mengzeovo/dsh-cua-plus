// Compiled only into the disposable Win11 lab build. Public invoke, pinned snapshot, no new endpoint.
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class FocusButton
{
    private static int consumed;

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsWindowEnabled(nint hwnd);

    [DllImport("user32.dll", ExactSpelling = true)]
    private static extern nint SendMessageTimeoutW(nint hwnd, uint msg, nuint wParam, nint lParam,
        uint flags, uint timeoutMs, out nuint result);

    private static void Require(bool ok)
    {
        if (!ok) throw new NativeFailure("WINDOW_CHANGED", "Dedicated button trial is not bound to the expected pair");
    }

    private static (string Id, string Exe) Trial()
    {
        Require(Environment.MachineName == "DSH-CUA-WIN11");
        var bin = new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory);
        string id = bin.Parent?.Parent?.Parent?.Parent?.Name ?? "";
        Require(Regex.IsMatch(id, @"\Arc4-[0-9a-f]{8}-[0-9a-f]{4}\z"));
        var root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), id);
        Require(string.Equals(bin.FullName.TrimEnd(Path.DirectorySeparatorChar), Path.Combine(root, "plus", "native", "bin", "win-x64"),
            StringComparison.OrdinalIgnoreCase));
        using var manifest = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(root, "measurement.json")));
        Require(manifest.RootElement.GetProperty("id").GetString() == id &&
            manifest.RootElement.GetProperty("feature").GetString() == "v030-button-prepared");
        return (id, Path.Combine(root, "bench", "tmp", "bin", "dsh-cua-fixture03.exe"));
    }

    private static uint CheckWindow(AppState app, nint hwnd, string title, RequestContext context)
    {
        var live = DesktopWindows.ResolveWindow(hwnd, context);
        Require(live != null && live.AppId == app.AppId && live.ExecutablePath == app.AppId &&
            live.ProcessId != Win32.GetCurrentProcessId() && WindowState.IsOnScreen(hwnd) && IsWindowEnabled(hwnd));
        var caption = new StringBuilder(64);
        Require(Win32.GetWindowText(hwnd, caption, caption.Capacity) == title.Length && caption.ToString() == title);
        return live!.ProcessId;
    }

    internal static void InvokeOnce(AppState app, WindowState target, ElementReference element, string elementId,
        nint foreground, RequestContext context)
    {
        context.Check();
        DesktopSession.RequireInteractive();
        var (id, exe) = Trial();
        Require(app.AppId == exe && foreground != 0 && foreground != target.Id && foreground == Win32.GetForegroundWindow());
        Require(app.Windows.TryGetValue(foreground, out var front) && front.IsCurrent && front.ProcessId != target.ProcessId);
        Require(ReferenceEquals(element.Window, target) && element.Element is ComUiaElement);
        var button = (ComUiaElement)element.Element;
        var node = button.ReadNode(context);
        Require(node.AutomationId == "submitB" && node.ControlType == "Button" && node.Name is "submitB" or "B确认提交"
            && node.Enabled == true && node.Focused == false && node.Patterns.Contains("Invoke"));
        var runtime = button.GetLiveRuntimeId(context);
        Require(runtime is [42, not 0] && AccessibilityTreeRead.RequireRuntimeId(runtime) == elementId);
        nint child = runtime![1];
        var className = new StringBuilder(128);
        Require(Win32.GetClassName(child, className, className.Capacity) > 0 &&
            className.ToString().StartsWith("WindowsForms10.BUTTON.", StringComparison.OrdinalIgnoreCase));
        uint pidA = CheckWindow(app, foreground, "D5A " + id, context);
        uint pidB = CheckWindow(app, target.Id, "D5B " + id, context);
        Require(pidA != pidB && pidB == target.ProcessId);
        target.RequireCurrent(app, context);
        target.RequireControl();
        DesktopSession.RequireInteractive();
        Require(Win32.GetCursorPos(out var before));
        Require(Win32.GetWindowThreadProcessId(child, out var owner) != 0 && owner == pidB &&
            Win32.GetAncestor(child, 2) == target.Id && Win32.IsChild(target.Id, child) &&
            Win32.IsWindowVisible(child) && IsWindowEnabled(child) && target.IsCurrent &&
            Win32.GetWindowThreadProcessId(foreground, out var frontPid) != 0 && frontPid == pidA &&
            Win32.GetForegroundWindow() == foreground);
        context.Check();
        Require(Interlocked.Exchange(ref consumed, 1) == 0);
        const uint BmClick = 0x00F5, AbortIfHung = 2, ErrorOnExit = 0x20;
        // The result parameter is undefined for BM_CLICK. No retry, UIA fallback or focus repair.
        if (SendMessageTimeoutW(child, BmClick, 0, 0, AbortIfHung | ErrorOnExit, 1000, out _) == 0)
            throw new NativeFailure("AX_TIMEOUT", "Trial confirmation delivery unknown; never retry");
        if (!target.IsCurrent || !front!.IsCurrent || Win32.GetForegroundWindow() != foreground ||
            !Win32.GetCursorPos(out var after) || before.X != after.X || before.Y != after.Y)
            throw new NativeFailure("WINDOW_CHANGED", "Pair or pointer changed during confirmation; never retry");
        context.Check();
    }
}
