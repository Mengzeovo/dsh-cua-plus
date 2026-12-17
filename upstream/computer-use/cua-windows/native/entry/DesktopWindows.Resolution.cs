// Pure window-identity helpers shared between native window discovery and portable unit checks.
using System.IO;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed record ResolvedWindow(nint Handle, string AppId, string? ExecutablePath, string ProcessName,
    uint ProcessId, uint? IntegrityLevel);

internal readonly record struct WindowAumidLookup(string? Value, NativeFailure? Error);

internal static partial class DesktopWindows
{
    /// <summary>Extracts the process name from a Win32 executable path without enumerating system processes.</summary>
    internal static string? ProcessNameFromExecutablePath(string? executablePath)
    {
        if (string.IsNullOrWhiteSpace(executablePath) || executablePath!.IndexOf('\0') >= 0) return null;
        try
        {
            var name = Path.GetFileNameWithoutExtension(executablePath);
            return string.IsNullOrWhiteSpace(name) ? null : name;
        }
        catch (ArgumentException)
        {
            return null;
        }
    }

    /// <summary>Reads window AUMIDs for a batch of handles in a single STA invocation, preserving per-handle failures.</summary>
    internal static WindowAumidLookup[] ReadWindowAumidsBatch(IReadOnlyList<nint> handles, Func<nint, string?> readSingle, Action check)
    {
        var results = new WindowAumidLookup[handles.Count];
        for (var i = 0; i < handles.Count; i++)
        {
            check();
            try
            {
                results[i] = new(readSingle(handles[i]), null);
            }
            catch (NativeFailure error)
            {
                results[i] = new(null, error);
            }
        }
        return results;
    }

    /// <summary>Assembles a resolved window while keeping AUMID-backed windows' <see cref="ResolvedWindow.ExecutablePath"/> null.</summary>
    internal static ResolvedWindow? BuildResolvedWindow(nint handle, uint processId, string processName, string processImagePath,
        string? windowAumid, Func<string?> readProcessAumid, Func<uint?> readIntegrity, Action check)
    {
        string? executablePath = null;
        string? appId;
        if (!string.IsNullOrEmpty(windowAumid))
        {
            appId = windowAumid;
        }
        else
        {
            appId = readProcessAumid();
            if (string.IsNullOrEmpty(appId))
            {
                executablePath = processImagePath;
                appId = executablePath;
            }
        }
        if (string.IsNullOrEmpty(appId)) return null;
        check();
        return new(handle, appId!, executablePath, processName, processId, readIntegrity());
    }
}
