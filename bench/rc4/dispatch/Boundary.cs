// Compiled ONLY in the disposable probe export. The sole substitute is PostMessageW.
using System.Text.Json;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class Boundary
{
    internal static void Trace(object entry) => File.AppendAllText(
        Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "dispatch.jsonl"),
        JsonSerializer.Serialize(entry, WireJson.Options) + "\n");

    private static int f8Ups, leftDowns, leftUps, middleDowns, middleUps, rightDowns;

    internal static bool Post(nint recipient, uint message, nuint flags, nint data)
    {
        bool refused = message switch
        {
            0x100 when flags == 120 => true, // F9 down
            0x101 when flags == 119 => ++f8Ups == 1,
            0x201 => ++leftDowns == 1,
            0x202 => ++leftUps == 1,
            0x207 => ++middleDowns == 1,
            0x208 => ++middleUps == 1, // final cleanup attempt
            0x204 => ++rightDowns == 2, // the second pad expires on down
            0x205 => true, // right up, while the fixture retires
            _ => false,
        };
        bool entered = Win32.IsWindow(recipient);
        long tick = Environment.TickCount64;
        bool doubles = (Win32.GetClassLongPtr(recipient, Win32.GCL_STYLE) & Win32.CS_DBLCLKS) != 0;
        if (refused && message is 0x205 or 0x204) SpinWait.SpinUntil(() => !Win32.IsWindow(recipient), 8000);
        bool valid = Win32.IsWindow(recipient);
        bool posted = !refused && Win32.PostMessage(recipient, message, flags, data);
        Trace(new { recipient = recipient.ToString(), message, flags = (long)flags, data = (long)data, entered, valid, refused, posted, tick, doubles, interval = Win32.GetDoubleClickTime() });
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
            Boundary.Trace(new { method, observer });
            return image;
        }
        if (method is not ("sendKeyEvent" or "toggleMouse" or "releaseHeldInputs" or "mouseMove" or "pressKey"))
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
