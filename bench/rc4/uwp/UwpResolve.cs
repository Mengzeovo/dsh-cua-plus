// Test entry for the detached, pinned backend only. Never a provider or a source of public IDs.
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;

internal static class UwpResolve
{
    private delegate void WinEvent(nint hook, uint kind, nint hwnd, int obj, int child, uint thread, uint time);
    [DllImport("user32.dll")] private static extern nint SetWinEventHook(uint first, uint last, nint module,
        WinEvent callback, uint process, uint thread, uint flags);
    [DllImport("user32.dll")] private static extern bool UnhookWinEvent(nint hook);

    private static readonly List<object> Trace = [];

    // Sole insertion, just before the original class return. No policy or return value replacement.
    internal static void Reached(nint window, uint pid, uint sid, string className)
    {
        var thread = Win32.GetWindowThreadProcessId(window, out var current);
        Trace.Add(new { hwnd = window.ToString(), pid, sid, thread = current == pid ? thread : 0, className,
            tick = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() });
    }

    private static void Emit(object row)
    {
        Console.WriteLine(JsonSerializer.Serialize(row));
        Console.Out.Flush();
    }

    // Only the controller can supply commands, never a window selector. EOF abandons the watch.
    private static async Task Expect(string command, Process app, CancellationToken cancellation)
    {
        if (await Task.Run(Console.ReadLine, cancellation).WaitAsync(cancellation) != command || app.HasExited)
            throw new InvalidOperationException("Interrupted UWP observation");
    }

    internal static async Task Run(Process app, string id, string aumid)
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var token = deadline.Token;
        await Expect("watch", app, token);
        await using var sta = new StaDispatcher("uwp-lifetime");
        await using var mta = new MtaDispatcher();
        // Metadata for the already-verified process only. No registration, launch, action, or grant.
        var title = "UWP " + id;
        var path = @"shell:AppsFolder\" + aumid;
        using var state = new AppState(Guid.NewGuid().ToString("N"), aumid, title,
            ApplicationAuthorization.Create(aumid, title, path), true, path);
        var policy = new InputGapPolicy(1000, 4000, InputEvents.All);
        var config = new NativeConfig(4096, 4096, 2000, 0, 2000, 5000, 1000, 10, 5000, 50, new(null, policy, policy));
        var context = new RequestContext(config, token, mta, sta, error => throw error,
            new HeldInputs(_ => throw new InvalidOperationException("Read-only test")), sta);

        // Out-of-context notifications are queued on this STA, independent of blocking controller I/O.
        // Keep create/destroy, show/hide, parent and cloak changes even before we have the HWND.
        var changes = new List<(nint Handle, uint Kind, uint Thread, uint Time)>();
        WinEvent callback = (_, kind, hwnd, obj, child, thread, time) =>
        {
            if (obj == 0 && child == 0 && kind is 0x8000 or 0x8001 or 0x8002 or 0x8003 or 0x800f or 0x8017 or 0x8018)
                changes.Add((hwnd, kind, thread, time));
        };
        var watch = await sta.Invoke(_ => SetWinEventHook(0x8000, 0x8018, 0, callback, (uint)app.Id, 0, 0), CancellationToken.None);
        if (watch == 0) throw new InvalidOperationException("Could not monitor window lifetime");
        try
        {
            using var image = File.OpenRead(Environment.ProcessPath!);
            var exe = Convert.ToHexStringLower(SHA256.HashData(image));
            var sample = Witness.Core(app, id, aumid, out var original);
            Emit(new { Source.backendRevision, Source.driverRevision, Source.nativeTree, Source.insertions, exe, sample });

            await Expect("resolve", app, token);
            var before = Witness.Core(app, id, aumid, out var target);
            if (target != original || state.Windows.Count != 0) throw new InvalidOperationException("Not the original uncached window");
            var cacheBefore = state.Windows.Count;
            string? code = null, message = null;
            try { DeepSeek.Cua.Windows.Windows.Resolve(state, target, context); }
            catch (NativeFailure error) { code = error.Code; message = error.Message; }
            var after = Witness.Core(app, id, aumid, out _);
            Emit(new { before, after, cacheBefore, cacheAfter = state.Windows.Count, code, message, trace = Trace });

            await Expect("finish", app, token);
            var last = Witness.Core(app, id, aumid, out _);
            await sta.Invoke(() => { }, token);
            var unhooked = await sta.Invoke(_ => UnhookWinEvent(watch), CancellationToken.None);
            if (!unhooked) throw new InvalidOperationException("Could not end window lifetime watch");
            watch = 0;
            var events = changes.Where(e => e.Handle == original).Select(e => new { e.Kind, e.Thread, e.Time }).ToArray();
            Emit(new { sample = last, events, unhooked });
        }
        finally
        {
            if (watch != 0) await sta.Invoke(_ => UnhookWinEvent(watch), CancellationToken.None);
            GC.KeepAlive(callback);
        }
    }
}
