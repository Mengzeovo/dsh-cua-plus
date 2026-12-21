// Actions use retained UIA references only after snapshot and window validation.
using System.Text.Json;
using System.Windows.Automation;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class AccessibilityActions
{
    internal static string[] Actions(ElementReference reference, RequestContext context) =>
        reference.Element.GetSupportedActionNames(context);

    /// <summary>Validates an accessibility action and its argument, and returns the step that performs it.</summary>
    internal static Action ResolvePerform(ElementReference reference, string action, JsonElement? argument, RequestContext context)
    {
        var (pattern, legacyInvoke, comInvoke) = PatternActions.ResolveOperation(action, argument);
        var invoke = reference.Element.ResolvePerform(pattern, legacyInvoke, comInvoke, context);
        var isScrollIntoView = ScrollSettling.IsScrollIntoViewAction(action);
        var isScroll = ScrollSettling.IsScrollAction(action);
        return () =>
        {
            (ElementBounds? Bounds, Win32.Rect WindowPixels) TrySampleBounds()
            {
                context.Check();
                if (!reference.Window.TryGeometry(out var geometry)) return (null, default);
                try
                {
                    var bounds = reference.Element.GetCurrentBoundingRectangle(context);
                    return (bounds, geometry.Pixels);
                }
                catch (ElementNotAvailableException)
                {
                    return (null, geometry.Pixels);
                }
            }

            (ElementBounds? Bounds, Win32.Rect WindowPixels) before = isScrollIntoView ? TrySampleBounds() : default;
            try { invoke(); }
            catch (ArgumentException)
            {
                throw new NativeFailure("INVALID_ARGUMENT", $"The control rejected the argument for {action}; check its accepted values before retrying");
            }
            catch (InvalidOperationException error) when (error is not ElementNotEnabledException)
            {
                throw new NativeFailure("UNSUPPORTED", $"The control could not complete {action} in its current state; read fresh state before further input");
            }
            if (isScroll) reference.Window.MarkScrolled();
            if (isScrollIntoView)
            {
                ScrollSettling.WaitAfterScrollIntoView(
                    before.Bounds,
                    before.WindowPixels,
                    TrySampleBounds,
                    () => Environment.TickCount64,
                    delay => ScrollSettling.Wait(context.Cancellation, delay),
                    context.Check);
            }
        };
    }

    /// <summary>Returns the step that performs the element's default action: invoke, else select, else toggle; null
    /// when the element supports none of them.</summary>
    internal static Action? ResolveInvoke(ElementReference reference, RequestContext context) =>
        reference.Element.ResolveInvoke(context);

    /// <summary>Validates a value against the element's value or range pattern, and returns the step that sets it.</summary>
    internal static Action ResolveSetValue(ElementReference reference, JsonElement value, RequestContext context)
    {
        if (value.ValueKind is not (JsonValueKind.String or JsonValueKind.Number)
            || value.ValueKind == JsonValueKind.Number && (!value.TryGetDouble(out var numeric) || !double.IsFinite(numeric)))
            throw new NativeFailure("INVALID_ARGUMENT", "The value must be a string or a finite number");
        return reference.Element.ResolveSetValue(value, context);
    }

    /// <summary>Finds the requested text and changes nothing; the returned step selects it.</summary>
    internal static (Action Perform, Action Cleanup) ResolveSelectText(ElementReference reference, string text, string? prefix, string? suffix,
        string selectionType, RequestContext context) =>
        reference.Element.ResolveSelectText(reference.Window, text, prefix, suffix, selectionType, context);
}
