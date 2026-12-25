// One disposable guest only: both test windows stay behind the user’s existing foreground.
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class ShellButton
{
    private static int stage;
    private static (nint A, uint PidA, nint B, uint PidB, nint Shell, uint ShellPid) bound;

    [DllImport("user32.dll")] private static extern nint GetShellWindow();

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsWindowEnabled(nint hwnd);

    [DllImport("user32.dll", ExactSpelling = true)]
    private static extern nint SendMessageTimeoutW(nint hwnd, uint msg, nuint wParam, nint lParam,
        uint flags, uint timeoutMs, out nuint result);

    private static void Require(bool ok, [System.Runtime.CompilerServices.CallerLineNumber] int guard = 0)
    {
        if (!ok) throw new NativeFailure("WINDOW_CHANGED", $"Dedicated button trial is not bound to the expected pair (guard {guard})");
    }

    private static string TrialRoot(DirectoryInfo bin)
    {
        string id = bin.Parent?.Parent?.Parent?.Parent?.Name ?? "";
        Require(Regex.IsMatch(id, @"\Arc4-[0-9a-f]{8}-[0-9a-f]{4}\z"));
        // offlineEnv redirects USERPROFILE, so net48 LocalApplicationData resolves inside
        // the disposable home (or to an empty string). Only this VM’s standard, unrelocated
        // system profile layout is supported; neither redirected variable chooses the root.
        var profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        Require(!string.IsNullOrWhiteSpace(profile) && Path.IsPathRooted(profile));
        var root = Path.Combine(profile, "AppData", "Local", id);
        var home = Path.Combine(root, "home");
        Require(string.Equals(Environment.GetEnvironmentVariable("USERPROFILE"), home, StringComparison.OrdinalIgnoreCase));
        Require(string.Equals(Environment.GetEnvironmentVariable("LOCALAPPDATA"), Path.Combine(home, "local"), StringComparison.OrdinalIgnoreCase));
        Require(string.Equals(bin.FullName.TrimEnd(Path.DirectorySeparatorChar), Path.Combine(root, "plus", "native", "bin", "win-x64"),
            StringComparison.OrdinalIgnoreCase));
        return root;
    }

    private static (string Id, string Exe) Trial()
    {
        Require(Environment.MachineName == "DSH-CUA-WIN11");
        var root = TrialRoot(new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory));
        var id = Path.GetFileName(root);
        using var manifest = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(root, "measurement.json")));
        Require(manifest.RootElement.GetProperty("id").GetString() == id &&
            manifest.RootElement.GetProperty("feature").GetString() == "v030-button-shell");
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

    private static bool SameDesktop(nint shell, uint pid) => shell != 0 && shell == GetShellWindow() &&
        Win32.GetForegroundWindow() == shell && Win32.GetWindowThreadProcessId(shell, out var owner) != 0 && owner == pid;

    internal static void Dispatch(AppState app, WindowState target, ElementReference element, JsonElement args,
        nint foreground, RequestContext context, Action? write)
    {
        context.Check();
        DesktopSession.RequireInteractive();
        var (id, exe) = Trial();
        bool filling = write != null;
        Require(string.Equals(app.AppId, exe, StringComparison.OrdinalIgnoreCase) && foreground != 0 && foreground == GetShellWindow());
        Require(Win32.GetWindowThreadProcessId(foreground, out var shellPid) != 0 && SameDesktop(foreground, shellPid));
        var witness = app.Windows.Values.Single(w => w.Id != target.Id && w.IsCurrent && WindowState.IsOnScreen(w.Id));
        Require(ReferenceEquals(element.Window, target) && element.Element is ComUiaElement);
        var control = (ComUiaElement)element.Element;
        var node = control.ReadNode(context);
        Require(node.Enabled == true && node.Focused == false);
        if (filling)
            Require(node.AutomationId == "textB" && node.ControlType == "Edit" && node.HasValue && node.Value == "" &&
                node.ValueWritable == "true" && args.GetProperty("value").GetString() == "focus-" + id);
        else
            Require(node.AutomationId == "submitB" && node.ControlType == "Button" && node.Name is "submitB" or "B确认提交"
                && node.Patterns.Contains("Invoke"));
        var runtime = control.GetLiveRuntimeId(context);
        Require(runtime is [42, not 0] && AccessibilityTreeRead.RequireRuntimeId(runtime) == args.GetProperty("elementId").GetString());
        nint child = runtime![1];
        var className = new StringBuilder(128);
        Require(Win32.GetClassName(child, className, className.Capacity) > 0 &&
            className.ToString().StartsWith(filling ? "WindowsForms10.EDIT." : "WindowsForms10.BUTTON.", StringComparison.OrdinalIgnoreCase));
        uint pidA = CheckWindow(app, witness.Id, "D5A " + id, context);
        uint pidB = CheckWindow(app, target.Id, "D5B " + id, context);
        Require(pidA == witness.ProcessId && pidB == target.ProcessId && pidA != pidB && pidA != shellPid && pidB != shellPid);
        var pair = (witness.Id, pidA, target.Id, pidB, foreground, shellPid);
        if (!filling) Require(Volatile.Read(ref stage) == 2 && bound == pair);
        target.RequireCurrent(app, context);
        target.RequireControl();
        DesktopSession.RequireInteractive();
        Require(Win32.GetCursorPos(out var before));
        Require(Win32.GetWindowThreadProcessId(child, out var owner) != 0 && owner == pidB &&
            Win32.GetAncestor(child, 2) == target.Id && Win32.IsChild(target.Id, child) &&
            Win32.IsWindowVisible(child) && IsWindowEnabled(child) && target.IsCurrent &&
            witness.IsCurrent && SameDesktop(foreground, shellPid));
        context.Check();
        int expected = filling ? 0 : 2;
        Require(Interlocked.CompareExchange(ref stage, expected + 1, expected) == expected);
        if (write != null) write();
        else
        {
            const uint BmClick = 0x00F5, AbortIfHung = 2, ErrorOnExit = 0x20;
            // The result parameter is undefined for BM_CLICK. No retry, UIA fallback or focus repair.
            if (SendMessageTimeoutW(child, BmClick, 0, 0, AbortIfHung | ErrorOnExit, 1000, out _) == 0)
                throw new NativeFailure("AX_TIMEOUT", "Trial confirmation delivery unknown; never retry");
        }
        if (!target.IsCurrent || !witness.IsCurrent || !SameDesktop(foreground, shellPid) ||
            !Win32.GetCursorPos(out var after) || before.X != after.X || before.Y != after.Y)
            throw new NativeFailure("WINDOW_CHANGED", "Desktop, pair or pointer changed; never retry");
        context.Check();
        if (filling) { bound = pair; Volatile.Write(ref stage, 2); }
    }
}
