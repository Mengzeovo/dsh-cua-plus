// C# 5 / .NET Framework 4.8. Guest-only, read-only witness; no activation or input.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
#if !RESOLVE_PROBE
using System.Web.Script.Serialization;
#endif

static class Witness
{
    delegate bool Visit(IntPtr hwnd, IntPtr param);
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr hwnd, Visit visit, IntPtr data);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect bounds);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, uint attribute, out uint value, uint size);
    [DllImport("kernel32.dll")] static extern void SetLastError(uint value);
    [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW", SetLastError=true)] static extern IntPtr Style(IntPtr hwnd, int index);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindow(string name, string title);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    static extern int GetApplicationUserModelId(IntPtr process, ref uint size, StringBuilder value);
    [DllImport("userenv.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool GetUserProfileDirectory(IntPtr token, StringBuilder profileDir, ref uint size);

    static string RealLocalAppData()
    {
        using (var id = WindowsIdentity.GetCurrent())
        {
            uint size = 260;
            var sb = new StringBuilder((int)size);
            if (!GetUserProfileDirectory(id.Token, sb, ref size))
            {
                sb = new StringBuilder((int)size);
                Require(GetUserProfileDirectory(id.Token, sb, ref size), "user-profile");
            }
            return Path.Combine(sb.ToString(), "AppData", "Local");
        }
    }

    static string ClassName(IntPtr h)
    {
        var name = new StringBuilder(257);
        Require(GetClassName(h, name, name.Capacity) > 0);
        return name.ToString();
    }

    static void Require(bool valid, string detail = null)
    {
        if (!valid) throw new InvalidOperationException(detail == null
            ? "UWP witness missing or identity changed"
            : "UWP witness missing or identity changed (" + detail + ")");
    }

    static string Started(Process p) { return p.StartTime.ToUniversalTime().Ticks.ToString(); }

    static object Observer()
    {
        using (var self = Process.GetCurrentProcess())
        using (var image = File.OpenRead(self.MainModule.FileName))
        using (var sha = System.Security.Cryptography.SHA256.Create())
        {
            var exe = BitConverter.ToString(sha.ComputeHash(image)).Replace("-", "").ToLowerInvariant();
            return new { pid = self.Id, start = Started(self), sid = self.SessionId, exe };
        }
    }

    static object Frame(Process app, string title)
    {
        var h = FindWindow("ApplicationFrameWindow", title);
        uint owner;
        Require(h != IntPtr.Zero && IsWindowVisible(h));
        Require(GetWindowThreadProcessId(h, out owner) != 0);
        using (var host = Process.GetProcessById((int)owner))
        {
            string image = host.MainModule.FileName;
            Require(String.Equals(image, Path.Combine(Environment.SystemDirectory, "ApplicationFrameHost.exe"), StringComparison.OrdinalIgnoreCase));
            bool child = false;
            EnumChildWindows(h, delegate(IntPtr candidate, IntPtr unused) {
                uint pid;
                if (GetWindowThreadProcessId(candidate, out pid) != 0 && pid == app.Id) child = true;
                return true;
            }, IntPtr.Zero);
            Require(child && !host.HasExited && FindWindow("ApplicationFrameWindow", title) == h);
            return new { hwnd = h.ToString(), pid = owner, start = Started(host), sid = host.SessionId,
                className = ClassName(h), image = Path.GetFileName(image), childPid = app.Id, childStart = Started(app),
                title, root = GetAncestor(h, 2).ToString(), observer = Observer() };
        }
    }

    internal static object Core(Process app, string id, string aumid, out IntPtr handle)
    {
        IntPtr h = IntPtr.Zero;
        int count = 0;
        Require(EnumWindows(delegate(IntPtr candidate, IntPtr unused) {
            uint pid;
            if (GetWindowThreadProcessId(candidate, out pid) != 0 && pid == app.Id && IsWindowVisible(candidate))
            {
                var name = new StringBuilder(257);
                if (GetClassName(candidate, name, name.Capacity) > 0 && name.ToString() == "Windows.UI.Core.CoreWindow")
                {
                    h = candidate;
                    count++;
                }
            }
            return true;
        }, IntPtr.Zero));
        Require(count == 1);
        uint pidNow;
        uint thread = GetWindowThreadProcessId(h, out pidNow);
        Require(thread != 0 && pidNow == app.Id);
        Rect bounds;
        Require(GetWindowRect(h, out bounds));
        SetLastError(0);
        long style = Style(h, -20).ToInt64();
        Require(style != 0 || Marshal.GetLastWin32Error() == 0);
        uint cloaked;
        Require(DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0); // DWMWA_CLOAKED
        var sample = new { id, aumid, pid = app.Id, start = Started(app), sid = app.SessionId,
            hwnd = h.ToString(), thread, root = GetAncestor(h, 2).ToString(), className = ClassName(h),
            visible = IsWindowVisible(h), tool = (style & 0x80) != 0, cloaked,
            width = bounds.Right - bounds.Left, height = bounds.Bottom - bounds.Top,
            tick = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), observer = Observer() };
        Require(GetWindowThreadProcessId(h, out pidNow) == thread && pidNow == app.Id);
        Require(!app.HasExited && sample.visible && !sample.tool && cloaked == 0 && sample.root == sample.hwnd);
        Require(sample.width > 0 && sample.height > 0 && sample.className == "Windows.UI.Core.CoreWindow");
        handle = h;
        return sample;
    }

    static int Main(string[] args)
    {
        try
        {
            Require(Environment.MachineName == "DSH-CUA-WIN11" && args.Length == 4, "args");
            string id = args[0];
            Require(Regex.IsMatch(id, @"^rc4-[0-9a-f]{8}-[0-9a-f]{4}\z"), "id");
            Require(Environment.GetEnvironmentVariable("DSH_CUA_ENV") == "vm" && Environment.GetEnvironmentVariable("DSH_CUA_VARIANT") == id, "env");
            Require(Environment.GetEnvironmentVariable("DSH_CUA_ALLOW_INPUT") == null && Environment.GetEnvironmentVariable("DSH_CUA_ALLOW_LOCKED") == null, "overrides");
            string home = Path.Combine(RealLocalAppData(), id);
            Require(String.Equals(Environment.GetEnvironmentVariable("DSH_INSTALL_ROOT"), home, StringComparison.OrdinalIgnoreCase), "install-root");
            // Read the real OS profile from the process token, and verify both env overrides stay isolated under this run.
            Require(String.Equals(Environment.GetEnvironmentVariable("LOCALAPPDATA"),
                Path.Combine(home, "home", "local"), StringComparison.OrdinalIgnoreCase), "localappdata");
            Require(String.Equals(Environment.GetEnvironmentVariable("USERPROFILE"),
                Path.Combine(home, "home"), StringComparison.OrdinalIgnoreCase), "userprofile");
            Require(String.Equals(AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\'),
                Path.Combine(home, "bench", "rc4", "uwp"), StringComparison.OrdinalIgnoreCase), "base-dir");
            using (var app = Process.GetProcessById(Int32.Parse(args[1])))
            {
                Require(app.SessionId == Process.GetCurrentProcess().SessionId && Started(app) == args[2], "proc-identity");
                Require(String.Equals(app.MainModule.FileName, Path.Combine(home, "uwp", "UwpFixture.exe"), StringComparison.OrdinalIgnoreCase), "proc-path");
                uint size = 256;
                var value = new StringBuilder((int)size);
                Require(GetApplicationUserModelId(app.Handle, ref size, value) == 0, "aumid-query");
                string aumid = value.ToString();
                Require(aumid == args[3] && Regex.IsMatch(aumid, @"^Dsh\.Cua\.Uwp\." + id + @"_[a-z0-9]{13}!App\z"), "aumid-match");
#if RESOLVE_PROBE
                UwpResolve.Run(app, id, aumid).GetAwaiter().GetResult();
#else
                var json = new JavaScriptSerializer();
                string request;
                while ((request = Console.ReadLine()) != null)
                {
                    Require(!app.HasExited && (request == "frame" || request == "core"));
                    IntPtr observed;
                    object data = request == "frame" ? Frame(app, "UWP " + id) : Core(app, id, aumid, out observed);
                    Require(!app.HasExited);
                    Console.WriteLine(json.Serialize(data));
                    Console.Out.Flush();
                }
#endif
            }
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
    }
}
