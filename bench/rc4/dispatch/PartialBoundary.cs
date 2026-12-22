// Only compiled in the temporary P2 export. A single serial actor and a screenshot observer.
using System.Text.Json;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class Boundary
{
    internal static void Trace(object entry) => File.AppendAllText(
        Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "dispatch.jsonl"),
        JsonSerializer.Serialize(entry, WireJson.Options) + "\n");

    private static readonly Dictionary<string, int> calls = new();
    private static (string Method, int Call) current;
    private static int count;
    private static CancellationTokenSource? stop;

    internal static void Begin(string method, CancellationTokenSource source)
    {
        if (stop != null) throw new InvalidOperationException("Overlapping input probes");
        calls.TryGetValue(method, out int n);
        current = (method, calls[method] = n + 1);
        count = 0;
        stop = source;
    }

    internal static void End() => stop = null;

    internal static bool Post(nint recipient, uint message, nuint flags, nint data)
    {
        int n = ++count;
        bool refused = current switch
        {
            ("pressKey" or "typeText" or "click" or "drag", 1) => n == 1,
            ("pressKey" or "typeText" or "click" or "drag", 2) => n == 2,
            ("pressKey" or "click", 3) => n == 3,
            ("pressKey", 4) => message == 0x101 && flags == 120, // refuse F9 up, never Shift up
            ("click", 4) => message == 0x202,
            ("mouseMove", 2) => true,
            ("click", 6) => n == 4,
            ("click", 7) => n == 2,
            ("drag", 3) => n == 4,
            ("drag", 4) => n == 23,
            ("drag", 6) => n == 4 || n == 5 && message == 0x202,
            _ => false,
        };
        bool cancel = current switch
        {
            ("pressKey", 5) or ("typeText" or "mouseMove", 3) => n == 1,
            ("click", 5) => n == 2,
            ("drag", 5) => n == 3,
            _ => false,
        };
        bool valid = Win32.IsWindow(recipient);
        bool posted = !refused && Win32.PostMessage(recipient, message, flags, data);
        if (cancel && posted) stop!.Cancel();
        Trace(new { n, recipient = recipient.ToString(), message, flags = (long)flags, data = (long)data, valid, refused, posted, cancel });
        return posted;
    }
}

internal sealed partial class DesktopExecutor
{
    private Guid observer;
    internal async Task<object> Measure(NativeRequest request, ClientState state, NativeConfig config,
        CancellationToken cancellation, Action<NativeFailure> reportFailure)
    {
        string method = request.Method;
        if (method == "screenshot")
        {
            var image = await Execute(request, state, config, cancellation, reportFailure);
            observer = state.Connection;
            Boundary.Trace(new { method, observer });
            return image;
        }
        if (method is not ("sendKeyEvent" or "toggleMouse" or "mouseMove" or "pressKey" or "typeText" or "click" or "drag"))
            return await Execute(request, state, config, cancellation, reportFailure);
        object? result = null;
        string? error = null;
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        Boundary.Begin(method, stop);
        try { return result = await Execute(request, state, config, stop.Token, reportFailure); }
        catch (NativeFailure failure) { error = failure.Code; throw; }
        catch (OperationCanceledException) { error = "NATIVE_CANCELLED"; throw; }
        finally
        {
            Boundary.End();
            Boundary.Trace(new { method, actor = state.Connection, observer, result, error, notices = activity.Take(observer) });
        }
    }
}
