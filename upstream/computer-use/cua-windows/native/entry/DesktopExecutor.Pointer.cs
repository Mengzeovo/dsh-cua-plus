// Pointer operations support window messages and foreground system input.
using System.Text.Json;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed partial class DesktopExecutor
{
    // A pointer operation names an element, whose current center it uses, or a coordinate in an observed window.
    private async Task<(WindowState Window, WindowGeometry Geometry, double X, double Y)> ResolvePointerTargetAsync(
        AppState app, WindowState window, JsonElement parameters, RequestContext context)
    {
        if (!parameters.TryGetProperty("elementId", out var elementId))
        {
            var target = Coordinate(app, window, parameters);
            return (target.Window, target.Window.RequireObservation(app, context), target.X, target.Y);
        }
        return await context.Mta.Invoke(() =>
        {
            var (element, pin) = Accessibility.PinElement(app, window, String(parameters, "snapshotId"), elementId.GetString()!, context);
            using (pin)
            {
                PointerBoundsSample<WindowGeometry> ReadSample()
                {
                    var bounds = element.Element.GetCurrentBoundingRectangle(context);
                    var geometry = element.Window.RequireObservation(app, context);
                    return new(bounds, geometry.Pixels, geometry);
                }
                var first = ReadSample();
                var settled = ScrollSettling.WaitForStablePointerBounds(
                    first,
                    element.Window.WasScrolledWithin(),
                    ReadSample,
                    () => Environment.TickCount64,
                    delay => ScrollSettling.Wait(context.Cancellation, delay),
                    context.Check);
                if (settled.Bounds is not { } finalBounds)
                    throw new NativeFailure("UNSUPPORTED", "The element has no pointer bounds");
                return (element.Window, settled.Geometry, finalBounds.CenterX - settled.Geometry.Pixels.Left,
                    finalBounds.CenterY - settled.Geometry.Pixels.Top);
            }
        }, context.Cancellation);
    }

    // Each method below makes every check that can fail before input is posted, and returns the step that posts it.

    private ResolvedOperation WindowPointer(ClientState state, RequestContext context, PointerSite site, Func<Task> post) =>
        new(async () =>
        {
            var dispatch = context.Dispatch;
            try { await dispatch.Run(post); }
            finally
            {
                // A partial gesture may have delivered only a move. A real down already notified peers.
                if (dispatch.Posted)
                {
                    site.Window.MarkAction();
                    activity.Dispatch(state.Connection, site.App.Handle, site.Window.Id, site.Window.ProcessId,
                        notifyPeers: !dispatch.PointerDown);
                }
            }
            if (site.Target.Gesture is PointerGesture.Move)
                return new HoverResult(dispatch.Posted, HoverRoute.WindowMessage, false);
            return SampleActionResult(dispatched: dispatch.Posted);
        }, site);

    private async Task<ResolvedOperation> ResolveMouseMove(ClientState state, JsonElement parameters, RequestContext context)
    {
        var app = state.App(String(parameters, "appHandle"));
        var pointer = await ResolvePointerTargetAsync(app, Selected(app, parameters, context), parameters, context);
        var site = new PointerSite(app, pointer.Window, pointer.Geometry,
            new(pointer.Window.Id, pointer.X, pointer.Y, new PointerGesture.Move()));
        HoverResult Moved(HoverResult result)
        {
            pointer.Window.MarkAction();
            activity.Dispatch(state.Connection, app.Handle, pointer.Window.Id, pointer.Window.ProcessId);
            return result;
        }
        if (Flag(parameters, "useSystemInput"))
        {
            var move = Input.ResolveMouseMove(app, pointer.Window, pointer.Geometry, pointer.X, pointer.Y, context);
            return new(() => Task.FromResult<object>(Moved(move())), site);
        }
        var post = await context.Sta.Invoke(_ => Input.ResolveMoveWindowMouse(pointer.Window, pointer.Geometry, pointer.X, pointer.Y, context),
            context.Cancellation);
        return WindowPointer(state, context, site, () => context.Sta.Invoke(post, context.Cancellation));
    }

    private async Task<ResolvedOperation> ResolveClick(ClientState state, JsonElement parameters, RequestContext context)
    {
        var app = state.App(String(parameters, "appHandle"));
        var window = Selected(app, parameters, context);
        int? hold = null;
        if (parameters.TryGetProperty("holdMs", out var duration))
        {
            if (!duration.TryGetInt32(out var value) || value > context.Config.MaxClickHoldMs)
                throw new NativeFailure("INVALID_ARGUMENT", "The requested click exceeds maxClickHoldMs");
            hold = value;
        }
        var button = OptionalString(parameters, "mouseButton") ?? "left";
        var count = parameters.TryGetProperty("clickCount", out var clickCount) ? clickCount.GetInt32() : 1;
        var modifiers = Modifiers(parameters);
        var pointer = await ResolvePointerTargetAsync(app, window, parameters, context);
        var site = new PointerSite(app, pointer.Window, pointer.Geometry,
            new(pointer.Window.Id, pointer.X, pointer.Y, new PointerGesture.Click(count, hold ?? 0)));
        void OnPointerDown() => activity.PointerDown(state.Connection, window.Id, window.ProcessId);

        var useSystemInput = Flag(parameters, "useSystemInput");
        // Held clicks and window messages already notified peers on button-down.
        ActionResult Clicked(nint before)
        {
            window.MarkAction();
            activity.Dispatch(state.Connection, app.Handle, window.Id, window.ProcessId, notifyPeers: useSystemInput && hold is null);
            return SampleActionResult(before);
        }
        if (useSystemInput)
        {
            DesktopSession.RequireInteractive();
            if (hold is { } held)
            {
                var press = Input.ResolveHoldClick(app, pointer.Window, pointer.Geometry, pointer.X, pointer.Y, button, count, modifiers,
                    held, context, OnPointerDown);
                return new(async () =>
                {
                    var before = Win32.GetForegroundWindow();
                    await press();
                    return Clicked(before);
                }, site);
            }
            var click = Input.ResolveClick(app, pointer.Window, pointer.Geometry, pointer.X, pointer.Y, button, count, modifiers, context);
            return new(() =>
            {
                var before = Win32.GetForegroundWindow();
                click();
                return Task.FromResult<object>(Clicked(before));
            }, site);
        }
        var post = await context.Sta.Invoke(_ => Input.ResolveGesture(pointer.Window, pointer.Geometry, pointer.X, pointer.Y,
            button, modifiers, context, OnPointerDown, count, hold ?? 0), context.Cancellation);
        return WindowPointer(state, context, site, post);
    }

    private async Task<ResolvedOperation> ResolveDrag(ClientState state, JsonElement parameters, RequestContext context)
    {
        var app = state.App(String(parameters, "appHandle"));
        var window = Selected(app, parameters, context);
        if (OptionalString(parameters, "snapshotId") is { } snapshot) Accessibility.RequireSnapshot(app, snapshot, window.Id);
        void OnPointerDown() => activity.PointerDown(state.Connection, window.Id, window.ProcessId);

        var button = OptionalString(parameters, "mouseButton") ?? "left";
        var modifiers = Modifiers(parameters);
        var fromX = parameters.GetProperty("fromX").GetDouble();
        var fromY = parameters.GetProperty("fromY").GetDouble();
        var toX = parameters.GetProperty("toX").GetDouble();
        var toY = parameters.GetProperty("toY").GetDouble();
        var durationMs = parameters.GetProperty("durationMs").GetInt32();
        var steps = parameters.GetProperty("steps").GetInt32();
        PointerSite Site(WindowGeometry geometry) =>
            new(app, window, geometry, new(window.Id, fromX, fromY, new PointerGesture.Drag(toX, toY, durationMs)));
        ActionResult Dragged(nint before)
        {
            window.MarkAction();
            activity.Dispatch(state.Connection, app.Handle, window.Id, window.ProcessId, notifyPeers: false);
            return SampleActionResult(before);
        }
        if (Flag(parameters, "useSystemInput"))
        {
            DesktopSession.RequireInteractive();
            var (observed, drag) = Input.ResolveDrag(app, window, fromX, fromY, toX, toY, button, modifiers, durationMs, steps, context,
                OnPointerDown);
            return new(async () =>
            {
                var before = Win32.GetForegroundWindow();
                await drag();
                return Dragged(before);
            }, Site(observed));
        }
        var geometry = window.RequireObservation(app, context);
        var post = await context.Sta.Invoke(_ => Input.ResolveGesture(window, geometry, fromX, fromY, button, modifiers,
            context, OnPointerDown, drag: (toX, toY, steps, durationMs)), context.Cancellation);
        return WindowPointer(state, context, Site(geometry), post);
    }
}
