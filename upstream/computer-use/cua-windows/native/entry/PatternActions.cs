// Cached observations and live dispatch share the same UIA operation definitions.
using System.Text.Json;
using Json.Schema;
using System.Windows.Automation;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

// Argument builders are used only while assembling the registered actions.
internal sealed record Argument<TValue>(Func<JsonElement?, TValue> Parse, JsonSchemaBuilder Schema);
internal sealed record PatternAction(
    string Name,
    Func<JsonElement?, Action<BasePattern>> Bind,
    Func<JsonElement?, Action<object>> BindCom,
    JsonSchema ParameterSchema);
internal sealed record PatternOperations(
    AutomationPattern Pattern,
    AutomationProperty Available,
    int PatternId,
    int AvailablePropertyId,
    Guid ComInterfaceId,
    PatternAction[] Actions)
{
    internal string Name { get; } = Pattern.ProgrammaticName[..^"PatternIdentifiers.Pattern".Length];
}

internal static class PatternActions
{
    private static JsonSchemaBuilder StringValue(string? description = null) => Described(SchemaValueType.String, description);
    private static JsonSchemaBuilder NumberValue(string? description = null) => Described(SchemaValueType.Number, description);
    private static JsonSchemaBuilder Described(SchemaValueType type, string? description)
    {
        var schema = new JsonSchemaBuilder().Type(type);
        return description is null ? schema : schema.Description(description);
    }

    private static double ParseFinite(JsonElement? value) => value is { ValueKind: JsonValueKind.Number } number
        && number.TryGetDouble(out var result) && double.IsFinite(result) ? result : throw Invalid("pass a finite number");

    private static Argument<string> Text(string description) => new(
        value => value is { ValueKind: JsonValueKind.String } text ? text.GetString()! : throw Invalid("pass a string"),
        StringValue(description));

    private static Argument<double> FiniteNumber(string description) => new(ParseFinite, NumberValue(description));

    private static Argument<int> Int32(string description) => new(
        value => value is { ValueKind: JsonValueKind.Number } number
            && number.TryGetInt32(out var result) ? result : throw Invalid("pass a 32-bit integer viewId"),
        NumberValue(description));

    private static Argument<double> PositiveNumber(string description) => new(
        value =>
        {
            var number = ParseFinite(value);
            return number > 0 ? number : throw Invalid("width and height must be positive");
        },
        NumberValue(description));

    private static Argument<double> Percent() => new(
        value =>
        {
            var number = ParseFinite(value);
            return number == ScrollPattern.NoScroll || number is >= 0 and <= 100
                ? number : throw Invalid("pass a scroll percentage from 0 to 100, or -1 to leave that axis unchanged");
        },
        NumberValue("Scroll percentage from 0 to 100, or -1 (NoScroll) to leave the axis unchanged."));

    internal static readonly PatternOperations[] Patterns = [
        new(InvokePattern.Pattern, AutomationElement.IsInvokePatternAvailableProperty,
            UiaIds.InvokePattern, UiaIds.IsInvokePatternAvailable, typeof(IUIAutomationInvokePattern).GUID, [
            NoArgument<InvokePattern, IUIAutomationInvokePattern>(nameof(InvokePattern.Invoke),
                pattern => pattern.Invoke(), pattern => pattern.Invoke()),
        ]),
        new(TogglePattern.Pattern, AutomationElement.IsTogglePatternAvailableProperty,
            UiaIds.TogglePattern, UiaIds.IsTogglePatternAvailable, typeof(IUIAutomationTogglePattern).GUID, [
            NoArgument<TogglePattern, IUIAutomationTogglePattern>(nameof(TogglePattern.Toggle),
                pattern => pattern.Toggle(), pattern => pattern.Toggle()),
        ]),
        new(SelectionItemPattern.Pattern, AutomationElement.IsSelectionItemPatternAvailableProperty,
            UiaIds.SelectionItemPattern, UiaIds.IsSelectionItemPatternAvailable, typeof(IUIAutomationSelectionItemPattern).GUID, [
            NoArgument<SelectionItemPattern, IUIAutomationSelectionItemPattern>(nameof(SelectionItemPattern.Select),
                pattern => pattern.Select(), pattern => pattern.Select()),
            NoArgument<SelectionItemPattern, IUIAutomationSelectionItemPattern>(nameof(SelectionItemPattern.AddToSelection),
                pattern => pattern.AddToSelection(), pattern => pattern.AddToSelection()),
            NoArgument<SelectionItemPattern, IUIAutomationSelectionItemPattern>(nameof(SelectionItemPattern.RemoveFromSelection),
                pattern => pattern.RemoveFromSelection(), pattern => pattern.RemoveFromSelection()),
        ]),
        new(ExpandCollapsePattern.Pattern, AutomationElement.IsExpandCollapsePatternAvailableProperty,
            UiaIds.ExpandCollapsePattern, UiaIds.IsExpandCollapsePatternAvailable, typeof(IUIAutomationExpandCollapsePattern).GUID, [
            NoArgument<ExpandCollapsePattern, IUIAutomationExpandCollapsePattern>(nameof(ExpandCollapsePattern.Expand),
                pattern => pattern.Expand(), pattern => pattern.Expand()),
            NoArgument<ExpandCollapsePattern, IUIAutomationExpandCollapsePattern>(nameof(ExpandCollapsePattern.Collapse),
                pattern => pattern.Collapse(), pattern => pattern.Collapse()),
        ]),
        new(ScrollItemPattern.Pattern, AutomationElement.IsScrollItemPatternAvailableProperty,
            UiaIds.ScrollItemPattern, UiaIds.IsScrollItemPatternAvailable, typeof(IUIAutomationScrollItemPattern).GUID, [
            NoArgument<ScrollItemPattern, IUIAutomationScrollItemPattern>(nameof(ScrollItemPattern.ScrollIntoView),
                pattern => pattern.ScrollIntoView(), pattern => pattern.ScrollIntoView()),
        ]),
        new(ValuePattern.Pattern, AutomationElement.IsValuePatternAvailableProperty,
            UiaIds.ValuePattern, UiaIds.IsValuePatternAvailable, typeof(IUIAutomationValuePattern).GUID, [
            WithArgument<ValuePattern, IUIAutomationValuePattern, string>(nameof(ValuePattern.SetValue),
                Text("Text to set as the element value."),
                (pattern, value) => pattern.SetValue(value),
                (pattern, value) => pattern.SetValue(value)),
        ]),
        new(RangeValuePattern.Pattern, AutomationElement.IsRangeValuePatternAvailableProperty,
            UiaIds.RangeValuePattern, UiaIds.IsRangeValuePatternAvailable, typeof(IUIAutomationRangeValuePattern).GUID, [
            WithArgument<RangeValuePattern, IUIAutomationRangeValuePattern, double>(nameof(RangeValuePattern.SetValue),
                FiniteNumber("Value within the element's current Minimum and Maximum; must be finite."),
                (pattern, value) => pattern.SetValue(value),
                (pattern, value) => pattern.SetValue(value)),
        ]),
        new(ScrollPattern.Pattern, AutomationElement.IsScrollPatternAvailableProperty,
            UiaIds.ScrollPattern, UiaIds.IsScrollPatternAvailable, typeof(IUIAutomationScrollPattern).GUID, [
            WithArgument<ScrollPattern, IUIAutomationScrollPattern, (ScrollAmount X, ScrollAmount Y)>(nameof(ScrollPattern.Scroll),
                Pair("horizontalAmount", "verticalAmount", EnumValue<ScrollAmount>()),
                (pattern, amount) => pattern.Scroll(amount.X, amount.Y),
                (pattern, amount) => pattern.Scroll((int)amount.X, (int)amount.Y)),
            WithArgument<ScrollPattern, IUIAutomationScrollPattern, ScrollAmount>(nameof(ScrollPattern.ScrollHorizontal), EnumValue<ScrollAmount>(),
                (pattern, amount) => pattern.ScrollHorizontal(amount),
                (pattern, amount) => pattern.Scroll((int)amount, (int)ScrollAmount.NoAmount)),
            WithArgument<ScrollPattern, IUIAutomationScrollPattern, ScrollAmount>(nameof(ScrollPattern.ScrollVertical), EnumValue<ScrollAmount>(),
                (pattern, amount) => pattern.ScrollVertical(amount),
                (pattern, amount) => pattern.Scroll((int)ScrollAmount.NoAmount, (int)amount)),
            WithArgument<ScrollPattern, IUIAutomationScrollPattern, (double X, double Y)>(nameof(ScrollPattern.SetScrollPercent),
                Pair("horizontalPercent", "verticalPercent", Percent()),
                (pattern, percent) => pattern.SetScrollPercent(percent.X, percent.Y),
                (pattern, percent) => pattern.SetScrollPercent(percent.X, percent.Y)),
        ]),
        new(TransformPattern.Pattern, AutomationElement.IsTransformPatternAvailableProperty,
            UiaIds.TransformPattern, UiaIds.IsTransformPatternAvailable, typeof(IUIAutomationTransformPattern).GUID, [
            WithArgument<TransformPattern, IUIAutomationTransformPattern, (double X, double Y)>(nameof(TransformPattern.Move),
                Pair("x", "y", FiniteNumber("Screen coordinate in pixels; must be finite.")),
                (pattern, point) => pattern.Move(point.X, point.Y),
                (pattern, point) => pattern.Move(point.X, point.Y)),
            WithArgument<TransformPattern, IUIAutomationTransformPattern, (double Width, double Height)>(nameof(TransformPattern.Resize),
                Pair("width", "height", PositiveNumber("Pixel dimension; must be positive.")),
                (pattern, size) => pattern.Resize(size.Width, size.Height),
                (pattern, size) => pattern.Resize(size.Width, size.Height)),
            WithArgument<TransformPattern, IUIAutomationTransformPattern, double>(nameof(TransformPattern.Rotate),
                FiniteNumber("Degrees; positive rotates clockwise and negative counterclockwise; must be finite."),
                (pattern, degrees) => pattern.Rotate(degrees),
                (pattern, degrees) => pattern.Rotate(degrees)),
        ]),
        new(WindowPattern.Pattern, AutomationElement.IsWindowPatternAvailableProperty,
            UiaIds.WindowPattern, UiaIds.IsWindowPatternAvailable, typeof(IUIAutomationWindowPattern).GUID, [
            NoArgument<WindowPattern, IUIAutomationWindowPattern>(nameof(WindowPattern.Close),
                pattern => pattern.Close(), pattern => pattern.Close()),
            WithArgument<WindowPattern, IUIAutomationWindowPattern, WindowVisualState>(nameof(WindowPattern.SetWindowVisualState), EnumValue<WindowVisualState>(),
                (pattern, state) => pattern.SetWindowVisualState(state),
                (pattern, state) => pattern.SetWindowVisualState((int)state)),
        ]),
        new(DockPattern.Pattern, AutomationElement.IsDockPatternAvailableProperty,
            UiaIds.DockPattern, UiaIds.IsDockPatternAvailable, typeof(IUIAutomationDockPattern).GUID, [
            WithArgument<DockPattern, IUIAutomationDockPattern, DockPosition>(nameof(DockPattern.SetDockPosition), EnumValue<DockPosition>(),
                (pattern, position) => pattern.SetDockPosition(position),
                (pattern, position) => pattern.SetDockPosition((int)position)),
        ]),
        new(MultipleViewPattern.Pattern, AutomationElement.IsMultipleViewPatternAvailableProperty,
            UiaIds.MultipleViewPattern, UiaIds.IsMultipleViewPatternAvailable, typeof(IUIAutomationMultipleViewPattern).GUID, [
            WithArgument<MultipleViewPattern, IUIAutomationMultipleViewPattern, int>(nameof(MultipleViewPattern.SetCurrentView),
                Int32("A 32-bit integer element view ID."),
                (pattern, view) => pattern.SetCurrentView(view),
                (pattern, view) => pattern.SetCurrentView(view)),
        ]),
        new(VirtualizedItemPattern.Pattern, AutomationElement.IsVirtualizedItemPatternAvailableProperty,
            UiaIds.VirtualizedItemPattern, UiaIds.IsVirtualizedItemPatternAvailable, typeof(IUIAutomationVirtualizedItemPattern).GUID, [
            NoArgument<VirtualizedItemPattern, IUIAutomationVirtualizedItemPattern>(nameof(VirtualizedItemPattern.Realize),
                pattern => pattern.Realize(), pattern => pattern.Realize()),
        ]),
        new(SynchronizedInputPattern.Pattern, AutomationElement.IsSynchronizedInputPatternAvailableProperty,
            UiaIds.SynchronizedInputPattern, UiaIds.IsSynchronizedInputPatternAvailable, typeof(IUIAutomationSynchronizedInputPattern).GUID, [
            WithArgument<SynchronizedInputPattern, IUIAutomationSynchronizedInputPattern, SynchronizedInputType>(nameof(SynchronizedInputPattern.StartListening), EnumValue<SynchronizedInputType>(),
                (pattern, inputType) => pattern.StartListening(inputType),
                (pattern, inputType) => pattern.StartListening((int)inputType)),
            NoArgument<SynchronizedInputPattern, IUIAutomationSynchronizedInputPattern>(nameof(SynchronizedInputPattern.Cancel),
                pattern => pattern.Cancel(), pattern => pattern.Cancel()),
        ]),
        new(SelectionPattern.Pattern, AutomationElement.IsSelectionPatternAvailableProperty, UiaIds.SelectionPattern, UiaIds.IsSelectionPatternAvailable, Guid.Empty, []),
        new(GridPattern.Pattern, AutomationElement.IsGridPatternAvailableProperty, UiaIds.GridPattern, UiaIds.IsGridPatternAvailable, Guid.Empty, []),
        new(GridItemPattern.Pattern, AutomationElement.IsGridItemPatternAvailableProperty, UiaIds.GridItemPattern, UiaIds.IsGridItemPatternAvailable, Guid.Empty, []),
        new(TablePattern.Pattern, AutomationElement.IsTablePatternAvailableProperty, UiaIds.TablePattern, UiaIds.IsTablePatternAvailable, Guid.Empty, []),
        new(TableItemPattern.Pattern, AutomationElement.IsTableItemPatternAvailableProperty, UiaIds.TableItemPattern, UiaIds.IsTableItemPatternAvailable, Guid.Empty, []),
        new(TextPattern.Pattern, AutomationElement.IsTextPatternAvailableProperty, UiaIds.TextPattern, UiaIds.IsTextPatternAvailable, typeof(IUIAutomationTextPattern).GUID, []),
        new(ItemContainerPattern.Pattern, AutomationElement.IsItemContainerPatternAvailableProperty, UiaIds.ItemContainerPattern, UiaIds.IsItemContainerPatternAvailable, Guid.Empty, []),
    ];

    internal static readonly int[] ActionableAvailabilityPropertyIds =
        Patterns.Select(pattern => pattern.Actions.Length > 0 ? pattern.AvailablePropertyId : 0).ToArray();

    internal static string[] Names(Func<PatternOperations, bool> supported) => Patterns
        .Where(supported).SelectMany(pattern => pattern.Actions.Select(action => action.Name)).ToArray();

    // Basic types and descriptive value limits; binding enforces the action's constraints.
    internal static JsonSchema Schema(string name) => Find(name).Action.ParameterSchema;

    // Bind validates the complete JSON argument before any UIA operation is attempted.
    internal static (AutomationPattern Pattern, Action<BasePattern> Invoke) Resolve(string name, JsonElement? argument)
    {
        var (pattern, action) = Find(name);
        return (pattern.Pattern, action.Bind(argument));
    }

    internal static (PatternOperations Pattern, Action<BasePattern> Legacy, Action<object> Com) ResolveOperation(string name, JsonElement? argument)
    {
        var (pattern, action) = Find(name);
        return (pattern, action.Bind(argument), action.BindCom(argument));
    }

    private static (PatternOperations Pattern, PatternAction Action) Find(string name)
    {
        foreach (var pattern in Patterns)
            foreach (var action in pattern.Actions)
                if (action.Name == name) return (pattern, action);
        throw new NativeFailure("UNSUPPORTED", "Use an exact Pattern.Action name from listActions");
    }

    // performAction takes one optional argument; a parameter-free action accepts omission or null.
    private static JsonSchema Parameters(JsonSchemaBuilder? argument) => new JsonSchemaBuilder()
        .Type(SchemaValueType.Object)
        .Properties(("argument", argument ?? new JsonSchemaBuilder().Type(SchemaValueType.Null)))
        .Required(argument is null ? Array.Empty<string>() : ["argument"])
        .AdditionalProperties(false)
        .Build();

    private static PatternAction NoArgument<T, TCom>(string method, Action<T> invoke, Action<TCom> invokeCom)
        where T : BasePattern where TCom : class =>
        new(Name<T>(method), value =>
        {
            if (value is { ValueKind: not (JsonValueKind.Null or JsonValueKind.Undefined) })
                throw Invalid("omit argument or pass null for this no-argument action");
            return pattern => invoke((T)pattern);
        }, value =>
        {
            if (value is { ValueKind: not (JsonValueKind.Null or JsonValueKind.Undefined) })
                throw Invalid("omit argument or pass null for this no-argument action");
            return pattern => invokeCom((TCom)pattern);
        }, Parameters(null));

    // Single parameters are direct JSON values; multiple parameters use their native parameter names.
    private static PatternAction WithArgument<T, TCom, TValue>(string method, Argument<TValue> argument,
        Action<T, TValue> invoke, Action<TCom, TValue> invokeCom)
        where T : BasePattern where TCom : class
    {
        var parse = argument.Parse;
        return new(Name<T>(method), value =>
        {
            var parsed = parse(value);
            return pattern => invoke((T)pattern, parsed);
        }, value =>
        {
            var parsed = parse(value);
            return pattern => invokeCom((TCom)pattern, parsed);
        }, Parameters(argument.Schema));
    }

    private static string Name<T>(string method) where T : BasePattern => typeof(T).Name[..^"Pattern".Length] + "." + method;

    private static NativeFailure Invalid(string expected) => new("INVALID_ARGUMENT", "Pattern action argument: " + expected);

    private static Argument<T> EnumValue<T>() where T : struct, Enum
    {
        var description = "Accepted values: " + string.Join(", ", Enum.GetNames<T>()) + " (case-sensitive).";
        return new(
            value =>
            {
                if (value is { ValueKind: JsonValueKind.String } text && Enum.TryParse<T>(text.GetString(), out var result)
                    && Enum.IsDefined(result) && result.ToString() == text.GetString()) return result;
                throw Invalid("pass one of: " + string.Join(", ", Enum.GetNames<T>()));
            },
            StringValue(description));
    }

    private static Argument<(T First, T Second)> Pair<T>(string first, string second, Argument<T> item)
    {
        var parse = item.Parse;
        return new(value =>
        {
            if (value is not { ValueKind: JsonValueKind.Object } fields
                || !fields.TryGetProperty(first, out var a) || !fields.TryGetProperty(second, out var b)
                || fields.EnumerateObject().Count() != 2)
                throw Invalid($"pass an object containing exactly {first} and {second}");
            return (parse(a), parse(b));
        }, new JsonSchemaBuilder()
            .Type(SchemaValueType.Object)
            .Properties((first, item.Schema), (second, item.Schema))
            .Required(first, second)
            .AdditionalProperties(false));
    }
}
