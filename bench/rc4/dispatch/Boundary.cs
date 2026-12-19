// Compiled ONLY in the disposable probe export. The sole substitute is PostMessageW.
using System.Text.Json;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class Boundary
{
    internal static void Trace(object entry) => File.AppendAllText(
        Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "dispatch.jsonl"),
        JsonSerializer.Serialize(entry, WireJson.Options) + "\n");

    internal static bool Post(nint recipient, uint message, nuint flags, nint data)
    {
        bool refused = message == 0x100 && flags == 120; // F9 down
        bool valid = Win32.IsWindow(recipient);
        bool posted = !refused && Win32.PostMessage(recipient, message, flags, data);
        Trace(new { recipient = recipient.ToString(), message, flags = (long)flags, data = (long)data, valid, refused, posted });
        return posted;
    }
}

// cua-mcp has no model pre-step. Read the real activity queue on behalf of the
// last screenshot observer, without installing, renewing or fabricating watches.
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
            Boundary.Trace(new { method, observer, prior = activity.Take(observer) });
            return image;
        }
        if (method is not ("sendKeyEvent" or "toggleMouse" or "releaseHeldInputs" or "mouseMove"))
            return await Execute(request, state, config, cancellation, reportFailure);
        object? result = null;
        string? error = null;
        try { return result = await Execute(request, state, config, cancellation, reportFailure); }
        catch (NativeFailure failure) { error = failure.Code; throw; }
        finally
        {
            Boundary.Trace(new { method, actor = state.Connection, observer, result, error, notices = activity.Take(observer) });
        }
    }
}
