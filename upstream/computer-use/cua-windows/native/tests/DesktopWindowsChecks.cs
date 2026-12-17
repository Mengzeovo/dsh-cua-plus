// Window identity resolution checks cover executable-to-process-name extraction, AUMID priority, and batched STA lookups.
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;

internal static class DesktopWindowsChecks
{
    internal static void Run(Action<bool, string> check)
    {
        // ProcessNameFromExecutablePath: standard, multi-dot, UWP, Edge, extended/UNC, Unicode, and invalid boundaries.
        check(DesktopWindows.ProcessNameFromExecutablePath(@"C:\Windows\explorer.exe") == "explorer",
            "Standard Win32 executable path yields lowercase file stem");
        check(DesktopWindows.ProcessNameFromExecutablePath(@"C:\Tools\MyApp.EXE") == "MyApp",
            "Uppercase .EXE extension is stripped");
        check(DesktopWindows.ProcessNameFromExecutablePath(@"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe") == "msedge",
            "Edge executable path resolves to msedge");
        check(DesktopWindows.ProcessNameFromExecutablePath(@"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal_1.22.0_x64__8wekyb3d8bbwe\WindowsTerminal.exe") == "WindowsTerminal",
            "Packaged WindowsApps executable path resolves to process name");
        check(DesktopWindows.ProcessNameFromExecutablePath(@"D:\Apps\My.Tool.v2.exe") == "My.Tool.v2",
            "Multi-dot executable path retains inner dots");
        check(DesktopWindows.ProcessNameFromExecutablePath(@"\\?\C:\Tools\dsh-cua-fixture.exe") == "dsh-cua-fixture",
            "Extended-length path resolves cleanly");
        check(DesktopWindows.ProcessNameFromExecutablePath(@"\\server\share\编辑器.exe") == "编辑器",
            "UNC and Unicode executable path resolves cleanly");
        check(DesktopWindows.ProcessNameFromExecutablePath(@"C:\Tools\MyTool") == "MyTool",
            "Extensionless executable path yields file name");
        check(DesktopWindows.ProcessNameFromExecutablePath(null) is null, "Null path returns null");
        check(DesktopWindows.ProcessNameFromExecutablePath("") is null, "Empty path returns null");
        check(DesktopWindows.ProcessNameFromExecutablePath("   ") is null, "Whitespace path returns null");
        check(DesktopWindows.ProcessNameFromExecutablePath(@"C:\Tools\") is null, "Trailing directory separator returns null");
        check(DesktopWindows.ProcessNameFromExecutablePath(@"C:\Tools\.exe") is null, "Dot-only extension returns null");
        check(DesktopWindows.ProcessNameFromExecutablePath("C:\\Tools\\bad\0name.exe") is null, "Embedded NUL character returns null");

        // BuildResolvedWindow: Edge App window AUMID, packaged process AUMID, plain Win32 exe fallback, and multi-instance.
        {
            var processAumidCalls = 0;
            var edgeWindow = DesktopWindows.BuildResolvedWindow(
                handle: 0x1001, processId: 4200, processName: "msedge",
                processImagePath: @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                windowAumid: "MSEdge.127.0.0.1_/form.edge1234.Default",
                readProcessAumid: () => { processAumidCalls++; return "SHOULD_NOT_BE_CALLED"; },
                readIntegrity: () => 0x2000u,
                check: () => { });
            check(edgeWindow is not null
                && edgeWindow.AppId == "MSEdge.127.0.0.1_/form.edge1234.Default"
                && edgeWindow.ExecutablePath is null
                && edgeWindow.ProcessName == "msedge"
                && edgeWindow.ProcessId == 4200
                && edgeWindow.IntegrityLevel == 0x2000u
                && processAumidCalls == 0,
                "Window AUMID takes precedence, keeps ExecutablePath null, and skips process AUMID lookup");
        }
        {
            var uwpWindow = DesktopWindows.BuildResolvedWindow(
                handle: 0x1002, processId: 5100, processName: "WindowsTerminal",
                processImagePath: @"C:\Program Files\WindowsApps\Microsoft.WindowsTerminal\WindowsTerminal.exe",
                windowAumid: null,
                readProcessAumid: () => "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App",
                readIntegrity: () => 0x2000u,
                check: () => { });
            check(uwpWindow is not null
                && uwpWindow.AppId == "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App"
                && uwpWindow.ExecutablePath is null
                && uwpWindow.ProcessName == "WindowsTerminal",
                "Packaged process AUMID sets AppId while keeping ExecutablePath null");
        }
        {
            var fixturePath = @"C:\work\dsh-cua-fixture.exe";
            var winFormsA = DesktopWindows.BuildResolvedWindow(
                handle: 0x2001, processId: 6001, processName: "dsh-cua-fixture",
                processImagePath: fixturePath,
                windowAumid: null,
                readProcessAumid: () => null,
                readIntegrity: () => 0x2000u,
                check: () => { });
            var winFormsB = DesktopWindows.BuildResolvedWindow(
                handle: 0x2002, processId: 6002, processName: "dsh-cua-fixture",
                processImagePath: fixturePath,
                windowAumid: "",
                readProcessAumid: () => "",
                readIntegrity: () => null,
                check: () => { });
            check(winFormsA is not null && winFormsA.AppId == fixturePath && winFormsA.ExecutablePath == fixturePath,
                "Unpackaged executable reuses processImagePath as both AppId and ExecutablePath");
            check(winFormsB is not null && winFormsB.AppId == fixturePath && winFormsB.ExecutablePath == fixturePath
                && winFormsB.Handle == 0x2002 && winFormsB.ProcessId == 6002 && winFormsB.IntegrityLevel is null,
                "Multi-instance unpackaged windows resolve independently and preserve null integrity level");
        }
        {
            var missingId = DesktopWindows.BuildResolvedWindow(
                handle: 0x2003, processId: 6003, processName: "orphan",
                processImagePath: "",
                windowAumid: null,
                readProcessAumid: () => null,
                readIntegrity: () => null,
                check: () => { });
            check(missingId is null, "Empty AppId and image path returns null instead of publishing an identity-less window");
        }

        // ReadWindowAumidsBatch: empty, normal order, per-handle NativeFailure isolation, and cancellation propagation.
        {
            var invoked = 0;
            var empty = DesktopWindows.ReadWindowAumidsBatch([], _ => { invoked++; return null; }, () => { });
            check(empty.Length == 0 && invoked == 0, "Empty batch produces empty results without invoking reader");
        }
        {
            var visited = new List<nint>();
            nint[] handles = [0x10, 0x20, 0x30, 0x40];
            var batch = DesktopWindows.ReadWindowAumidsBatch(handles, handle =>
            {
                visited.Add(handle);
                if (handle == 0x10) return "App.One";
                if (handle == 0x20) throw new NativeFailure("PERMISSION_DENIED", "elevated");
                if (handle == 0x30) return null;
                throw new NativeFailure("APP_IDENTITY_UNAVAILABLE", "transient");
            }, () => { });
            check(visited.SequenceEqual(handles) && batch.Length == 4, "Batch visits every handle in order");
            check(batch[0] == new WindowAumidLookup("App.One", null), "Successful AUMID is preserved");
            check(batch[1].Value is null && batch[1].Error?.Code == "PERMISSION_DENIED",
                "Per-handle PERMISSION_DENIED is captured without aborting subsequent handles");
            check(batch[2] == new WindowAumidLookup(null, null), "Absent AUMID is preserved as null without error");
            check(batch[3].Value is null && batch[3].Error?.Code == "APP_IDENTITY_UNAVAILABLE",
                "Other NativeFailure errors are captured on their handle slot for ordered caller handling");
        }
        {
            var visited = new List<nint>();
            var checksRun = 0;
            var cancelled = false;
            try
            {
                DesktopWindows.ReadWindowAumidsBatch([0x1, 0x2, 0x3], handle =>
                {
                    visited.Add(handle);
                    return "ok";
                }, () =>
                {
                    checksRun++;
                    if (checksRun == 2) throw new OperationCanceledException();
                });
            }
            catch (OperationCanceledException) { cancelled = true; }
            check(cancelled && visited.SequenceEqual([0x1]),
                "Cancellation aborts the batched STA lookup immediately without reading remaining handles");
        }
    }
}
