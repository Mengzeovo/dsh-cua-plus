// Observations stop when the interactive input desktop is unavailable or the Windows session is locked.
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class DesktopSession
{
    private static readonly int WtsInfoExSize = Marshal.SizeOf<Win32.WtsInfoEx>();

    // Windows 7 and Windows Server 2008 R2 (6.1) reversed WTS_SESSIONSTATE_LOCK and WTS_SESSIONSTATE_UNLOCK.
    private static bool UsesReversedWin7Flags =>
        !OperatingSystem.IsWindowsVersionAtLeast(6, 2) && OperatingSystem.IsWindowsVersionAtLeast(6, 1);

    internal readonly record struct SessionObservation(bool? Active, bool? FlagsLocked, bool HasExtendedInfo);

    internal static bool? Locked() => Evaluate(QuerySession(Win32.WtsCurrentSession), QueryInputDesktop);

    internal static bool? InterpretSessionFlags(int sessionFlags, bool reversedWin7Flags) => sessionFlags switch
    {
        Win32.WtsSessionStateLock => !reversedWin7Flags,
        Win32.WtsSessionStateUnlock => reversedWin7Flags,
        Win32.WtsSessionStateUnknown => null,
        _ => null,
    };

    internal static SessionObservation? TryReadSessionInfoEx(nint buffer, int bytes, bool reversedWin7Flags)
    {
        if (buffer == 0 || bytes < WtsInfoExSize || Marshal.ReadInt32(buffer) != 1) return null;
        var info = Marshal.PtrToStructure<Win32.WtsInfoEx>(buffer);
        var active = info.Data.SessionState == Win32.WtsActive;
        var flagsLocked = InterpretSessionFlags(info.Data.SessionFlags, reversedWin7Flags);
        return new SessionObservation(active, flagsLocked, HasExtendedInfo: true);
    }

    private static SessionObservation QuerySession(int sessionId)
    {
        if (Win32.WTSQuerySessionInformation(0, sessionId, Win32.WtsSessionInfoEx, out var buffer, out var bytes))
        {
            try
            {
                if (TryReadSessionInfoEx(buffer, bytes, UsesReversedWin7Flags) is { } observation) return observation;
            }
            finally
            {
                if (buffer != 0) Win32.WTSFreeMemory(buffer);
            }
        }
        if (!Win32.WTSQuerySessionInformation(0, sessionId, Win32.WtsConnectState, out var state, out var stateBytes))
            return new SessionObservation(null, null, HasExtendedInfo: false);
        try
        {
            var active = state != 0 && stateBytes >= sizeof(int) && Marshal.ReadInt32(state) == Win32.WtsActive;
            return new SessionObservation(active, null, HasExtendedInfo: false);
        }
        finally
        {
            if (state != 0) Win32.WTSFreeMemory(state);
        }
    }

    private static bool? QueryInputDesktop()
    {
        var desktop = Win32.OpenInputDesktop(0, false, 1);
        if (desktop == 0) return Marshal.GetLastWin32Error() == 5 ? true : null;
        try
        {
            var name = new StringBuilder(256);
            if (!Win32.GetUserObjectInformation(desktop, 2, name, name.Capacity * sizeof(char), out _)) return null;
            return !string.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase);
        }
        finally { Win32.CloseDesktop(desktop); }
    }

    internal static bool? Evaluate(SessionObservation session, Func<bool?> queryInputDesktop)
    {
        if (session.Active is null) return null;
        if (session.Active == false) return true;
        if (session.FlagsLocked == true) return true;
        // Input desktop check still catches UAC secure desktop (Winlogon) and separate screensaver desktops.
        var desktopLocked = queryInputDesktop();
        if (desktopLocked == true) return true;
        if (desktopLocked is null) return null;
        // On Windows 11 the input desktop remains "Default" while locked, so if WTSSessionInfoEx succeeded
        // but reported WTS_SESSIONSTATE_UNKNOWN (or an unrecognized flag), fail closed as unknown (null).
        if (session.HasExtendedInfo && session.FlagsLocked is null) return null;
        return false;
    }

    internal static void RequireInteractive()
    {
        if (Locked() != false) throw new NativeFailure("SESSION_LOCKED", "Unlock Windows and return to an interactive desktop before observing or sending input");
    }

    internal static object Status(bool captureAvailable)
    {
        using var identity = WindowsIdentity.GetCurrent();
        return new
        {
            platform = "windows", sessionLocked = Locked(),
            captureAvailable,
            elevated = new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator),
            helper = new { path = Environment.ProcessPath, name = "dsh-cua-windows" },
        };
    }
}
