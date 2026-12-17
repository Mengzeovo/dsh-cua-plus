// Session lock detection checks cover WTSINFOEXW layout, version-aware SessionFlags, and tri-state evaluation.
using System.Runtime.InteropServices;
using DeepSeek.Cua.Windows;

internal static class DesktopSessionChecks
{
    internal static void Run(Action<bool, string> check)
    {
        // Verify exact WtsApi32.h layout on this architecture (Level=0, Data=8, SessionState=12, SessionFlags=16, LogonTime=168).
        var level1Size = Marshal.SizeOf<Win32.WtsInfoExLevel1>();
        var infoExSize = Marshal.SizeOf<Win32.WtsInfoEx>();
        var dataOffset = (int)Marshal.OffsetOf<Win32.WtsInfoEx>(nameof(Win32.WtsInfoEx.Data));
        var stateOffset = (int)Marshal.OffsetOf<Win32.WtsInfoExLevel1>(nameof(Win32.WtsInfoExLevel1.SessionState));
        var flagsOffset = (int)Marshal.OffsetOf<Win32.WtsInfoExLevel1>(nameof(Win32.WtsInfoExLevel1.SessionFlags));
        var logonOffset = (int)Marshal.OffsetOf<Win32.WtsInfoExLevel1>(nameof(Win32.WtsInfoExLevel1.LogonTime));
        check(Win32.WtsCurrentSession == -1, "WTS_CURRENT_SESSION is -1");
        check(level1Size == 224, $"WTSINFOEX_LEVEL1_W size is 224 bytes (actual {level1Size})");
        check(infoExSize == 232, $"WTSINFOEXW size is 232 bytes (actual {infoExSize})");
        check((int)Marshal.OffsetOf<Win32.WtsInfoEx>(nameof(Win32.WtsInfoEx.Level)) == 0, "WTSINFOEXW.Level starts at offset 0");
        check(dataOffset == 8, $"WTSINFOEXW.Data is 8-byte aligned (actual {dataOffset})");
        check(dataOffset + stateOffset == 12, $"SessionState sits at byte offset 12 (actual {dataOffset + stateOffset})");
        check(dataOffset + flagsOffset == 16, $"SessionFlags sits at byte offset 16 (actual {dataOffset + flagsOffset})");
        check(logonOffset == 160, $"LogonTime aligns to 8-byte boundary at offset 160 inside level 1 (actual {logonOffset})");

        // InterpretSessionFlags: Win8/10/11 normal semantics vs Win7/2008R2 reversed-flag defect.
        check(DesktopSession.InterpretSessionFlags(Win32.WtsSessionStateLock, reversedWin7Flags: false) == true,
            "Win8+ treats WTS_SESSIONSTATE_LOCK (0) as locked");
        check(DesktopSession.InterpretSessionFlags(Win32.WtsSessionStateUnlock, reversedWin7Flags: false) == false,
            "Win8+ treats WTS_SESSIONSTATE_UNLOCK (1) as unlocked");
        check(DesktopSession.InterpretSessionFlags(Win32.WtsSessionStateUnknown, reversedWin7Flags: false) is null,
            "Win8+ treats WTS_SESSIONSTATE_UNKNOWN (-1) as unknown");
        check(DesktopSession.InterpretSessionFlags(99, reversedWin7Flags: false) is null,
            "Unrecognized SessionFlags value maps to unknown");
        check(DesktopSession.InterpretSessionFlags(Win32.WtsSessionStateLock, reversedWin7Flags: true) == false,
            "Win7 treats WTS_SESSIONSTATE_LOCK (0) as unlocked");
        check(DesktopSession.InterpretSessionFlags(Win32.WtsSessionStateUnlock, reversedWin7Flags: true) == true,
            "Win7 treats WTS_SESSIONSTATE_UNLOCK (1) as locked");
        check(DesktopSession.InterpretSessionFlags(Win32.WtsSessionStateUnknown, reversedWin7Flags: true) is null,
            "Win7 still treats WTS_SESSIONSTATE_UNKNOWN (-1) as unknown");

        // Binary marshaling round-trip and buffer validation.
        var buffer = Marshal.AllocHGlobal(infoExSize + 16);
        try
        {
            for (var i = 0; i < infoExSize + 16; i++) Marshal.WriteByte(buffer, i, 0);
            Marshal.WriteInt32(buffer, 0, 1); // Level = 1
            Marshal.WriteInt32(buffer, 8, 1); // SessionId = 1
            Marshal.WriteInt32(buffer, 12, Win32.WtsActive);
            Marshal.WriteInt32(buffer, 16, Win32.WtsSessionStateLock);

            var lockedInfo = DesktopSession.TryReadSessionInfoEx(buffer, infoExSize, reversedWin7Flags: false);
            check(lockedInfo == new DesktopSession.SessionObservation(true, true, true),
                "Raw WTSINFOEXW with active state and lock flag parses as active+locked");
            check(DesktopSession.TryReadSessionInfoEx(buffer, infoExSize + 16, reversedWin7Flags: false) == lockedInfo,
                "Larger buffer with Level=1 still parses cleanly");
            check(DesktopSession.TryReadSessionInfoEx(0, infoExSize, reversedWin7Flags: false) is null,
                "Null WTS buffer is rejected");
            check(DesktopSession.TryReadSessionInfoEx(buffer, infoExSize - 1, reversedWin7Flags: false) is null,
                "Truncated WTSINFOEXW buffer is rejected before marshaling");

            Marshal.WriteInt32(buffer, 16, Win32.WtsSessionStateUnlock);
            check(DesktopSession.TryReadSessionInfoEx(buffer, infoExSize, reversedWin7Flags: false)
                == new DesktopSession.SessionObservation(true, false, true),
                "Raw WTSINFOEXW with unlock flag parses as active+unlocked");

            Marshal.WriteInt32(buffer, 16, Win32.WtsSessionStateUnknown);
            check(DesktopSession.TryReadSessionInfoEx(buffer, infoExSize, reversedWin7Flags: false)
                == new DesktopSession.SessionObservation(true, null, true),
                "Raw WTSINFOEXW with unknown flag parses as active+unknown");

            Marshal.WriteInt32(buffer, 12, 4); // WTSDisconnected
            Marshal.WriteInt32(buffer, 16, Win32.WtsSessionStateUnlock);
            check(DesktopSession.TryReadSessionInfoEx(buffer, infoExSize, reversedWin7Flags: false)
                == new DesktopSession.SessionObservation(false, false, true),
                "Disconnected SessionState is captured as inactive");

            Marshal.WriteInt32(buffer, 0, 2); // Unknown Level
            check(DesktopSession.TryReadSessionInfoEx(buffer, infoExSize, reversedWin7Flags: false) is null,
                "Unsupported WTSINFOEXW Level triggers fallback");
        }
        finally { Marshal.FreeHGlobal(buffer); }

        // Tri-state evaluation matrix.
        var desktopCalled = false;
        Func<bool?> desktop(bool? value) => () => { desktopCalled = true; return value; };

        desktopCalled = false;
        check(DesktopSession.Evaluate(new(null, null, false), desktop(false)) is null && !desktopCalled,
            "Unavailable WTS state returns unknown without querying input desktop");

        desktopCalled = false;
        check(DesktopSession.Evaluate(new(false, false, true), desktop(false)) == true && !desktopCalled,
            "Disconnected session is immediately locked");

        desktopCalled = false;
        check(DesktopSession.Evaluate(new(true, true, true), desktop(false)) == true && !desktopCalled,
            "Win11 lock screen (SessionFlags=LOCK even with Default input desktop) reports locked");

        check(DesktopSession.Evaluate(new(true, false, true), desktop(false)) == false,
            "Active + UNLOCK + Default desktop reports unlocked");
        check(DesktopSession.Evaluate(new(true, false, true), desktop(true)) == true,
            "Active + UNLOCK + Winlogon/UAC/screensaver desktop still reports locked");
        check(DesktopSession.Evaluate(new(true, false, true), desktop(null)) is null,
            "Active + UNLOCK + unreadable input desktop reports unknown");

        check(DesktopSession.Evaluate(new(true, null, true), desktop(true)) == true,
            "Active + UNKNOWN + non-Default desktop reports locked");
        check(DesktopSession.Evaluate(new(true, null, true), desktop(false)) is null,
            "Active + UNKNOWN + Default desktop fails closed as unknown");
        check(DesktopSession.Evaluate(new(true, null, true), desktop(null)) is null,
            "Active + UNKNOWN + unreadable desktop reports unknown");

        check(DesktopSession.Evaluate(new(true, null, false), desktop(false)) == false,
            "Fallback (no WTSSessionInfoEx) + Active + Default desktop reports unlocked");
        check(DesktopSession.Evaluate(new(true, null, false), desktop(true)) == true,
            "Fallback (no WTSSessionInfoEx) + Active + non-Default desktop reports locked");
        check(DesktopSession.Evaluate(new(true, null, false), desktop(null)) is null,
            "Fallback (no WTSSessionInfoEx) + Active + unreadable desktop reports unknown");
    }
}
