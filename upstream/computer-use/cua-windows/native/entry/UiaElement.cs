// Unified UIA element abstraction backed by either native COM IUIAutomationElement or legacy AutomationElement.
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows.Automation;
using System.Windows.Automation.Text;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal interface IUiaElement
{
    int[]? GetLiveRuntimeId(RequestContext context);
    ElementBounds? GetCurrentBoundingRectangle(RequestContext context);
    string[] GetSupportedActionNames(RequestContext context);
    Action ResolvePerform(PatternOperations pattern, Action<BasePattern> legacyInvoke, Action<object> comInvoke, RequestContext context);
    Action? ResolveInvoke(RequestContext context);
    Action ResolveSetValue(JsonElement value, RequestContext context);
    (Action Perform, Action Cleanup) ResolveSelectText(WindowState window, string text, string? prefix, string? suffix,
        string selectionType, RequestContext context);
}

internal sealed partial class ComUiaElement : IUiaElement, IDisposable
{
    private nint raw;
    private (double X, double Y, double Width, double Height)? cachedBounds;
    private bool hasCachedBounds;

    internal ComUiaElement(nint elementPtr)
    {
        if (elementPtr == 0) throw new ArgumentNullException(nameof(elementPtr));
        raw = elementPtr;
        ComOwnershipTracker.ElementAcquired();
    }

    internal nint RawPtr => RequireRaw();

    private nint RequireRaw()
    {
        var ptr = Volatile.Read(ref raw);
        return ptr != IntPtr.Zero ? ptr : throw new ElementNotAvailableException();
    }

    public void Dispose()
    {
        var owned = Interlocked.Exchange(ref raw, IntPtr.Zero);
        if (owned == IntPtr.Zero) return;
        try { ComRawUia.Release(owned); }
        finally { ComOwnershipTracker.ElementReleased(); }
    }

    internal int[]? TryGetCachedRuntimeId()
    {
        var element = RequireRaw();
        ComVariant value = default;
        try
        {
            var hr = ComRawUia.GetCachedPropertyValueEx(element, UiaIds.RuntimeId, ignoreDefault: 1, out value);
            if (hr == UiaIds.E_INVALIDARG || hr == UiaIds.UIA_E_INVALIDOPERATION || hr == UiaIds.UIA_E_NOTSUPPORTED)
                return null;
            UiaComErrors.ThrowIfFailed(hr);
            return value.TryGetIntArray();
        }
        finally { value.Clear(); }
    }

    internal (double X, double Y, double Width, double Height)? TryGetCachedBounds() =>
        hasCachedBounds ? cachedBounds : GetCachedBounds(RequireRaw());

    internal bool TryGetCachedChildren(SnapshotResources owner, out IReadOnlyList<ComUiaElement>? children)
    {
        var element = RequireRaw();
        if (!ComRawUia.TryGetCachedChildrenRaw(element, out var rawArray))
        {
            children = null;
            return false;
        }
        if (rawArray == 0)
        {
            children = Array.Empty<ComUiaElement>();
            return true;
        }
        ComOwnershipTracker.TransientAcquired();
        try
        {
            UiaComErrors.ThrowIfFailed(ComRawUia.ArrayGetLength(rawArray, out var length));
            if (length == 0)
            {
                children = Array.Empty<ComUiaElement>();
                return true;
            }
            var items = new ComUiaElement[length];
            for (var i = 0; i < length; i++)
            {
                UiaComErrors.ThrowIfFailed(ComRawUia.ArrayGetElement(rawArray, i, out var childRaw));
                if (childRaw == 0) throw new ElementNotAvailableException();
                var child = new ComUiaElement(childRaw);
                owner.Track(child);
                items[i] = child;
            }
            children = items;
            return true;
        }
        finally
        {
            try { ComRawUia.Release(rawArray); }
            finally { ComOwnershipTracker.TransientReleased(); }
        }
    }

    internal AccessibilityNode ReadNode(RequestContext context)
    {
        var element = RequireRaw();
        var typeId = GetCachedInt(element, UiaIds.ControlType);
        List<string>? patternNames = null;
        var hasValuePattern = false;
        var hasRangeValuePattern = false;
        var hasTextPattern = false;
        var hasTogglePattern = false;
        var hasExpandCollapsePattern = false;
        var hasSelectionItemPattern = false;
        foreach (var pattern in PatternActions.Patterns)
        {
            var propertyId = pattern.AvailablePropertyId;
            if (!GetCachedBoolFlag(element, propertyId)) continue;
            (patternNames ??= new List<string>(4)).Add(pattern.Name);
            switch (propertyId)
            {
                case UiaIds.IsValuePatternAvailable: hasValuePattern = true; break;
                case UiaIds.IsRangeValuePatternAvailable: hasRangeValuePattern = true; break;
                case UiaIds.IsTextPatternAvailable: hasTextPattern = true; break;
                case UiaIds.IsTogglePatternAvailable: hasTogglePattern = true; break;
                case UiaIds.IsExpandCollapsePatternAvailable: hasExpandCollapsePattern = true; break;
                case UiaIds.IsSelectionItemPatternAvailable: hasSelectionItemPattern = true; break;
            }
        }
        var password = GetCachedBoolFlag(element, UiaIds.IsPassword);
        string? value = null;
        var hasValue = false;
        string? writable = typeId == UiaIds.EditControlType || typeId == UiaIds.DocumentControlType ? "unknown" : null;
        if (hasValuePattern)
        {
            hasValue = true;
            if (!password) value = GetCachedString(element, UiaIds.ValueValue);
            writable = GetCachedBool(element, UiaIds.ValueIsReadOnly) is bool readOnly ? (readOnly ? "false" : "true") : "unknown";
        }
        else if (hasRangeValuePattern)
        {
            hasValue = true;
            if (GetCachedDouble(element, UiaIds.RangeValueValue) is double number)
                value = number.ToString("G", CultureInfo.InvariantCulture);
            writable = GetCachedBool(element, UiaIds.RangeValueIsReadOnly) is bool readOnly ? (readOnly ? "false" : "true") : "unknown";
        }
        else if (hasTogglePattern && GetCachedInt(element, UiaIds.ToggleState) is int toggle && toggle is 0 or 1 or 2)
        {
            hasValue = true;
            value = toggle == 2 ? "mixed" : toggle == 1 ? "true" : "false";
        }
        bool? selectionWritable = null;
        var hasSelection = false;
        TextMatch? selection = null;
        string? selectedText = null;
        if (!password && hasTextPattern)
        {
            using var textLease = RequireCurrentPattern<IUIAutomationTextPattern>(
                UiaIds.TextPattern, typeof(IUIAutomationTextPattern).GUID, context);
            using var document = new ComLease<IUIAutomationTextRange>(context.Ax(() => UiaComErrors.Call(() =>
            {
                textLease.Value.get_DocumentRange(out var range);
                return range ?? throw new InvalidOperationException("DocumentRange was null");
            })));
            var maxLen = context.Config.MaxResponseBytes;
            value = context.Ax(() => UiaComErrors.Call(() =>
            {
                document.Value.GetText(maxLen, out var text);
                return text ?? "";
            }));
            hasValue = true;
            selectionWritable = context.Ax(() => UiaComErrors.Call(() =>
            {
                textLease.Value.get_SupportedTextSelection(out var supported);
                return supported;
            })) != (int)SupportedTextSelection.None;
            hasSelection = true;
            using var ranges = new ComLease<IUIAutomationTextRangeArray>(context.Ax(() => UiaComErrors.Call(() =>
            {
                textLease.Value.GetSelection(out var array);
                return array;
            })));
            var rangeCount = ranges.HasValue
                ? context.Ax(() => UiaComErrors.Call(() => { ranges.Value.get_Length(out var len); return len; }))
                : 0;
            if (rangeCount == 1)
            {
                using var selectedRange = new ComLease<IUIAutomationTextRange>(context.Ax(() => UiaComErrors.Call(() =>
                {
                    ranges.Value.GetElement(0, out var range);
                    return range ?? throw new ElementNotAvailableException();
                })));
                selectedText = context.Ax(() => UiaComErrors.Call(() =>
                {
                    selectedRange.Value.GetText(maxLen, out var text);
                    return text ?? "";
                }));
                selection = ReadSelectionOffset(context, document.Value, selectedRange.Value, value, selectedText, maxLen);
            }
        }
        var bounds = GetCachedBounds(element);
        cachedBounds = bounds;
        hasCachedBounds = true;
        var expanded = hasExpandCollapsePattern && GetCachedInt(element, UiaIds.ExpandCollapseState) is int state
            ? (state == 1 ? true : state == 0 ? false : (bool?)null)
            : null;
        return new()
        {
            ControlType = UiaIds.ControlTypeName(typeId),
            Name = GetCachedString(element, UiaIds.Name) ?? "",
            HelpText = GetCachedString(element, UiaIds.HelpText) ?? "",
            AutomationId = GetCachedString(element, UiaIds.AutomationId) ?? "",
            Value = value,
            HasValue = hasValue,
            ValueWritable = writable,
            Enabled = GetCachedBool(element, UiaIds.IsEnabled, ignoreDefaultValue: false),
            Focused = GetCachedBool(element, UiaIds.HasKeyboardFocus, ignoreDefaultValue: false),
            Selected = hasSelectionItemPattern ? GetCachedBool(element, UiaIds.SelectionItemIsSelected) : null,
            Expanded = expanded,
            HasSelection = hasSelection,
            Selection = selection,
            SelectedText = selectedText,
            SelectionWritable = selectionWritable,
            Patterns = patternNames is null ? [] : patternNames.ToArray(),
            Bounds = bounds,
        };
    }

    // Moving even a cloned endpoint can focus the HWND in WindowsEditBoxRange.
    // Observation may compare ranges but must never move them to count a prefix.
    private static TextMatch? ReadSelectionOffset(RequestContext context, IUIAutomationTextRange document,
        IUIAutomationTextRange selected, string value, string selectedText, int limit)
    {
        // A truncated document can conceal another occurrence or its true end.
        if (value.Length >= limit || selectedText.Length > value.Length) return null;
        if (selectedText.Length != 0)
        {
            int start = value.IndexOf(selectedText, StringComparison.Ordinal);
            if (start < 0 || value.IndexOf(selectedText, start + 1, StringComparison.Ordinal) >= 0) return null;
            return new TextMatch(start, selectedText.Length);
        }
        if (value.Length == 0) return new TextMatch(0, 0);

        // UIA guarantees ordering, not UTF-16 distance. Only equality proves a caret offset.
        bool? At(TextPatternRangeEndpoint endpoint) => context.Ax(() => UiaComErrors.Call<bool?>(() =>
        {
            try
            {
                selected.CompareEndpoints((int)TextPatternRangeEndpoint.Start, document, (int)endpoint, out int order);
                return order == 0;
            }
            catch (Exception e) when (e is NotImplementedException or NotSupportedException
                or COMException { HResult: UiaIds.UIA_E_NOTSUPPORTED })
            {
                return null; // Optional offset unavailable. Never try a moving fallback.
            }
        }));
        return At(TextPatternRangeEndpoint.Start) switch
        {
            true => new TextMatch(0, 0),
            false when At(TextPatternRangeEndpoint.End) == true => new TextMatch(value.Length, 0),
            _ => null,
        };
    }

    // Only an actual HWND-backed Edit/Value or Button/Invoke can enter the background route.
    internal bool SupportsBackgroundAction(bool button)
    {
        var element = RequireRaw();
        return GetCachedInt(element, UiaIds.ControlType) == (button ? UiaIds.ButtonControlType : UiaIds.EditControlType)
            && GetCachedBoolFlag(element, button ? UiaIds.IsInvokePatternAvailable : UiaIds.IsValuePatternAvailable);
    }

    internal bool MatchesBackgroundAction(nint child, bool button, RequestContext context)
    {
        var element = RequireRaw();
        bool Same(int property, Func<ComVariant, bool> test) => context.Ax(() =>
        {
            ComVariant value = default;
            try
            {
                return ComRawUia.TryReadProperty(element, property, cached: false, out value) && test(value);
            }
            finally { value.Clear(); }
        });
        bool SameText(int property)
        {
            var observed = GetCachedString(element, property);
            return string.IsNullOrEmpty(observed) || Same(property, v => v.TryGetString() == observed);
        }
        if (button)
        {
            // A cached Invoke flag alone cannot authorize a native click (e.g. Select/Toggle fallback).
            using var invoke = TryGetCurrentPattern<IUIAutomationInvokePattern>(UiaIds.InvokePattern, typeof(IUIAutomationInvokePattern).GUID, context);
            if (!invoke.HasValue) return false;
        }
        const int NativeWindowHandle = 30020; // Live only; do not expand every tree's cache request.
        return Same(NativeWindowHandle, v => v.TryGetInt() == (int)child)
            && Same(UiaIds.ControlType, v => v.TryGetInt() == (button ? UiaIds.ButtonControlType : UiaIds.EditControlType))
            && SameText(UiaIds.AutomationId) && SameText(UiaIds.Name)
            && GetCurrentBool(element, UiaIds.IsEnabled, context) == true
            && GetCurrentBool(element, UiaIds.HasKeyboardFocus, context) == false
            && (button ? GetCurrentBool(element, UiaIds.IsInvokePatternAvailable, context) == true
                       : GetCurrentBool(element, UiaIds.IsValuePatternAvailable, context) == true
                         && GetCurrentBool(element, UiaIds.ValueIsReadOnly, context) == false);
    }

    public int[]? GetLiveRuntimeId(RequestContext context)
    {
        var element = RequireRaw();
        return context.Ax(() =>
        {
            var hr = ComRawUia.GetRuntimeId(element, out var psa);
            UiaComErrors.ThrowIfFailed(hr);
            return OleAut32.ReadAndDestroyIntSafeArray(psa);
        });
    }

    public ElementBounds? GetCurrentBoundingRectangle(RequestContext context)
    {
        var element = RequireRaw();
        return context.Ax(() =>
        {
            ComVariant value = default;
            try
            {
                if (!ComRawUia.TryReadProperty(element, UiaIds.BoundingRectangle, cached: false, out value))
                    return (ElementBounds?)null;
                return value.TryGetBounds() is { } b ? new ElementBounds(b.X, b.Y, b.Width, b.Height) : (ElementBounds?)null;
            }
            finally { value.Clear(); }
        });
    }

    public string[] GetSupportedActionNames(RequestContext context)
    {
        var element = RequireRaw();
        var mask = context.Ax(() => ComUiaClient.Current.ReadPropertyBoolMask(element, PatternActions.ActionableAvailabilityPropertyIds));
        var names = new List<string>();
        for (var i = 0; i < PatternActions.Patterns.Length; i++)
        {
            if ((mask & (1UL << i)) == 0) continue;
            foreach (var action in PatternActions.Patterns[i].Actions)
                names.Add(action.Name);
        }
        return names.ToArray();
    }

    public Action ResolvePerform(PatternOperations pattern, Action<BasePattern> legacyInvoke, Action<object> comInvoke, RequestContext context)
    {
        using (RequireCurrentPattern(pattern.PatternId, pattern.ComInterfaceId, context)) { }
        return () =>
        {
            using var live = RequireCurrentPattern(pattern.PatternId, pattern.ComInterfaceId, context);
            context.Ax(() => UiaComErrors.Call(() => { comInvoke(live.Value); return true; }));
        };
    }

    public Action? ResolveInvoke(RequestContext context)
    {
        using (var invoke = TryGetCurrentPattern<IUIAutomationInvokePattern>(UiaIds.InvokePattern, typeof(IUIAutomationInvokePattern).GUID, context))
        {
            if (invoke.HasValue)
                return () =>
                {
                    using var live = RequireCurrentPattern<IUIAutomationInvokePattern>(UiaIds.InvokePattern, typeof(IUIAutomationInvokePattern).GUID, context);
                    context.Ax(() => UiaComErrors.Call(() => { live.Value.Invoke(); return true; }));
                };
        }
        using (var select = TryGetCurrentPattern<IUIAutomationSelectionItemPattern>(UiaIds.SelectionItemPattern, typeof(IUIAutomationSelectionItemPattern).GUID, context))
        {
            if (select.HasValue)
                return () =>
                {
                    using var live = RequireCurrentPattern<IUIAutomationSelectionItemPattern>(UiaIds.SelectionItemPattern, typeof(IUIAutomationSelectionItemPattern).GUID, context);
                    context.Ax(() => UiaComErrors.Call(() => { live.Value.Select(); return true; }));
                };
        }
        using (var toggle = TryGetCurrentPattern<IUIAutomationTogglePattern>(UiaIds.TogglePattern, typeof(IUIAutomationTogglePattern).GUID, context))
        {
            if (toggle.HasValue)
                return () =>
                {
                    using var live = RequireCurrentPattern<IUIAutomationTogglePattern>(UiaIds.TogglePattern, typeof(IUIAutomationTogglePattern).GUID, context);
                    context.Ax(() => UiaComErrors.Call(() => { live.Value.Toggle(); return true; }));
                };
        }
        return null;
    }

    // Only the dedicated pair test implements this partial method. No production callback.
    partial void BeforeValueWrite();

    public Action ResolveSetValue(JsonElement value, RequestContext context)
    {
        using (var valLease = TryGetCurrentPattern<IUIAutomationValuePattern>(UiaIds.ValuePattern, typeof(IUIAutomationValuePattern).GUID, context))
        {
            if (valLease.HasValue)
            {
                var readOnly = context.Ax(() => UiaComErrors.Call(() => { valLease.Value.get_CurrentIsReadOnly(out var ro); return ro != 0; }));
                if (readOnly) throw new NativeFailure("UNSUPPORTED", "The control value is read-only");
                var text = value.ValueKind == JsonValueKind.String
                    ? value.GetString()!
                    : value.GetDouble().ToString("G", CultureInfo.InvariantCulture);
                return () =>
                {
                    using var live = RequireCurrentPattern<IUIAutomationValuePattern>(UiaIds.ValuePattern, typeof(IUIAutomationValuePattern).GUID, context);
                    context.Ax(() => UiaComErrors.Call(() =>
                    {
                        BeforeValueWrite();
#if CUA_FAST_FORM_GUARD
                        context.FastFormWrite?.Invoke();
#endif
                        live.Value.SetValue(text);
                        return true;
                    }));
                };
            }
        }
        var number = double.NaN;
        if (value.ValueKind == JsonValueKind.Number) { if (!value.TryGetDouble(out number)) number = double.NaN; }
        else if (!double.TryParse(value.GetString(), NumberStyles.Float, CultureInfo.InvariantCulture, out number)) number = double.NaN;
        if (!double.IsFinite(number)) throw new NativeFailure("INVALID_ARGUMENT", "This control requires a finite numeric value");
        using (var range = RequireCurrentPattern<IUIAutomationRangeValuePattern>(UiaIds.RangeValuePattern, typeof(IUIAutomationRangeValuePattern).GUID, context))
        {
            var (readOnly, min, max) = context.Ax(() => UiaComErrors.Call(() =>
            {
                range.Value.get_CurrentIsReadOnly(out var ro);
                range.Value.get_CurrentMinimum(out var lo);
                range.Value.get_CurrentMaximum(out var hi);
                return (ro != 0, lo, hi);
            }));
            if (readOnly || number < min || number > max)
                throw new NativeFailure("UNSUPPORTED", "The control cannot accept this value");
        }
        return () =>
        {
#if CUA_FAST_FORM_GUARD
            if (context.FastFormWrite != null) throw new NativeFailure("BATCH_GUARD_STOPPED", "RangeValue is not a fast-form edit");
#endif
            using var live = RequireCurrentPattern<IUIAutomationRangeValuePattern>(UiaIds.RangeValuePattern, typeof(IUIAutomationRangeValuePattern).GUID, context);
            context.Ax(() => UiaComErrors.Call(() => { live.Value.SetValue(number); return true; }));
        };
    }

    public (Action Perform, Action Cleanup) ResolveSelectText(WindowState window, string text, string? prefix, string? suffix,
        string selectionType, RequestContext context)
    {
        ComLease<IUIAutomationTextPattern>? patternLease = null;
        ComLease<IUIAutomationTextRange>? selectedLease = null;
        try
        {
            patternLease = RequireCurrentPattern<IUIAutomationTextPattern>(UiaIds.TextPattern, typeof(IUIAutomationTextPattern).GUID, context);
            var supported = context.Ax(() => UiaComErrors.Call(() =>
            {
                patternLease.Value.get_SupportedTextSelection(out var mode);
                return mode;
            }));
            if (supported == (int)SupportedTextSelection.None)
                throw new NativeFailure("UNSUPPORTED", "The control does not support text selection");
            var isPassword = GetCurrentBool(RequireRaw(), UiaIds.IsPassword, context) == true;
            var maxReadLength = context.Config.MaxResponseBytes;
            using var document = new ComLease<IUIAutomationTextRange>(context.Ax(() => UiaComErrors.Call(() =>
            {
                patternLease.Value.get_DocumentRange(out var doc);
                return doc ?? throw new InvalidOperationException("DocumentRange was null");
            })));
            var value = context.Ax(() => UiaComErrors.Call(() =>
            {
                document.Value.GetText(maxReadLength, out var s);
                return s ?? "";
            }));
            var expected = TextSelection.Find(value, text, prefix, suffix);
            using var search = new ComLease<IUIAutomationTextRange>(context.Ax(() => UiaComErrors.Call(() =>
            {
                document.Value.Clone(out var cloned);
                return cloned ?? throw new ElementNotAvailableException();
            })));
            while (true)
            {
                context.Check();
                var foundRaw = context.Ax(() => UiaComErrors.Call(() =>
                {
                    search.Value.FindText(text, backward: 0, ignoreCase: 0, out var found);
                    return found;
                }));
                if (foundRaw is null) break;
                using var foundLease = new ComLease<IUIAutomationTextRange>(foundRaw);
                using var before = new ComLease<IUIAutomationTextRange>(context.Ax(() => UiaComErrors.Call(() =>
                {
                    document.Value.Clone(out var cloned);
                    return cloned ?? throw new ElementNotAvailableException();
                })));
                context.Ax(() => UiaComErrors.Call(() =>
                {
                    before.Value.MoveEndpointByRange((int)TextPatternRangeEndpoint.End, foundLease.Value, (int)TextPatternRangeEndpoint.Start);
                    return true;
                }));
                var beforeLength = context.Ax(() => UiaComErrors.Call(() =>
                {
                    before.Value.GetText(maxReadLength, out var s);
                    return (s ?? "").Length;
                }));
                if (beforeLength == expected.Start)
                {
                    selectedLease = new ComLease<IUIAutomationTextRange>(foundLease.Detach());
                    break;
                }
                using var oldStart = new ComLease<IUIAutomationTextRange>(context.Ax(() => UiaComErrors.Call(() =>
                {
                    search.Value.Clone(out var cloned);
                    return cloned ?? throw new ElementNotAvailableException();
                })));
                context.Ax(() => UiaComErrors.Call(() =>
                {
                    search.Value.MoveEndpointByRange((int)TextPatternRangeEndpoint.Start, foundLease.Value, (int)TextPatternRangeEndpoint.Start);
                    search.Value.MoveEndpointByUnit((int)TextPatternRangeEndpoint.Start, (int)TextUnit.Character, 1, out _);
                    return true;
                }));
                var cmp = context.Ax(() => UiaComErrors.Call(() =>
                {
                    search.Value.CompareEndpoints((int)TextPatternRangeEndpoint.Start, oldStart.Value, (int)TextPatternRangeEndpoint.Start, out var c);
                    return c;
                }));
                if (cmp <= 0) break;
            }
            if (selectedLease is null || context.Ax(() => UiaComErrors.Call(() =>
            {
                selectedLease.Value.GetText(maxReadLength, out var s);
                return s ?? "";
            })) != text)
                throw new NativeFailure("SELECTION_CHANGED", "The control text changed; read fresh state before selecting");
            if (selectionType == "cursor_before")
                context.Ax(() => UiaComErrors.Call(() =>
                {
                    selectedLease.Value.MoveEndpointByRange((int)TextPatternRangeEndpoint.End, selectedLease.Value, (int)TextPatternRangeEndpoint.Start);
                    return true;
                }));
            else if (selectionType == "cursor_after")
                context.Ax(() => UiaComErrors.Call(() =>
                {
                    selectedLease.Value.MoveEndpointByRange((int)TextPatternRangeEndpoint.Start, selectedLease.Value, (int)TextPatternRangeEndpoint.End);
                    return true;
                }));
            var allowRangeFallback = !isPassword && selectionType == "text" && expected.Length > 0 && value.Length < maxReadLength;
            var ownedPattern = patternLease;
            var ownedSelected = selectedLease;
            patternLease = null;
            selectedLease = null;
            void Cleanup()
            {
                var p = Interlocked.Exchange(ref ownedPattern, null);
                var s = Interlocked.Exchange(ref ownedSelected, null);
                if (p is null && s is null) return;
                context.Mta.EnqueueRelease(() =>
                {
                    try { s?.Dispose(); }
                    finally { p?.Dispose(); }
                });
            }
            void Perform()
            {
                var p = Volatile.Read(ref ownedPattern) ?? throw new ObjectDisposedException(nameof(IUIAutomationTextPattern));
                var s = Volatile.Read(ref ownedSelected) ?? throw new ObjectDisposedException(nameof(IUIAutomationTextRange));
                try
                {
                    context.Ax(() => UiaComErrors.Call(() => { s.Value.Select(); return true; }));
                    var remainingBudgetMs = (int)Math.Max(0, context.Config.TimeoutMs - context.Elapsed.TotalMilliseconds);
                    var maxWaitMs = Math.Min(TextSelectionVerify.MaxWaitMs, remainingBudgetMs);
                    var retained = TextSelectionVerify.WaitUntilRetained(
                        expected,
                        text,
                        value,
                        allowRangeFallback,
                        () => window.IsCurrent,
                        readDetails =>
                        {
                            using var actual = new ComLease<IUIAutomationTextRangeArray>(context.Ax(() => UiaComErrors.Call(() =>
                            {
                                p.Value.GetSelection(out var array);
                                return array;
                            })));
                            var length = actual.HasValue
                                ? context.Ax(() => UiaComErrors.Call(() => { actual.Value.get_Length(out var len); return len; }))
                                : 0;
                            if (length != 1)
                                return new(length, null, null, null, null, null, false);
                            using var actual0 = new ComLease<IUIAutomationTextRange>(context.Ax(() => UiaComErrors.Call(() =>
                            {
                                actual.Value.GetElement(0, out var range);
                                return range ?? throw new ElementNotAvailableException();
                            })));
                            var startCompare = context.Ax(() => UiaComErrors.Call(() =>
                            {
                                actual0.Value.CompareEndpoints((int)TextPatternRangeEndpoint.Start, s.Value, (int)TextPatternRangeEndpoint.Start, out var c);
                                return c;
                            }));
                            int? endCompare = startCompare == 0
                                ? context.Ax(() => UiaComErrors.Call(() =>
                                {
                                    actual0.Value.CompareEndpoints((int)TextPatternRangeEndpoint.End, s.Value, (int)TextPatternRangeEndpoint.End, out var c);
                                    return c;
                                }))
                                : null;
                            if (startCompare == 0 && endCompare == 0)
                                return new(1, 0, 0, null, null, null, false);
                            if (!readDetails)
                                return new(1, startCompare, endCompare, null, null, null, false);
                            context.Check();
                            if (!window.IsCurrent)
                                return new(1, startCompare, endCompare, null, null, null, false);
                            using var currentDocument = new ComLease<IUIAutomationTextRange>(context.Ax(() => UiaComErrors.Call(() =>
                            {
                                p.Value.get_DocumentRange(out var doc);
                                return doc ?? throw new InvalidOperationException("DocumentRange was null");
                            })));
                            var currentDocText = context.Ax(() => UiaComErrors.Call(() =>
                            {
                                currentDocument.Value.GetText(maxReadLength, out var str);
                                return str ?? "";
                            }));
                            using var prefixRange = new ComLease<IUIAutomationTextRange>(context.Ax(() => UiaComErrors.Call(() =>
                            {
                                currentDocument.Value.Clone(out var cloned);
                                return cloned ?? throw new ElementNotAvailableException();
                            })));
                            context.Ax(() => UiaComErrors.Call(() =>
                            {
                                prefixRange.Value.MoveEndpointByRange((int)TextPatternRangeEndpoint.End, actual0.Value, (int)TextPatternRangeEndpoint.Start);
                                return true;
                            }));
                            var prefixText = context.Ax(() => UiaComErrors.Call(() =>
                            {
                                prefixRange.Value.GetText(maxReadLength, out var str);
                                return str ?? "";
                            }));
                            var actualText = context.Ax(() => UiaComErrors.Call(() =>
                            {
                                actual0.Value.GetText(maxReadLength, out var str);
                                return str ?? "";
                            }));
                            var truncated = currentDocText.Length >= maxReadLength || prefixText.Length >= maxReadLength || actualText.Length >= maxReadLength;
                            return new(1, startCompare, endCompare, currentDocText, prefixText.Length, actualText, truncated);
                        },
                        () => Environment.TickCount64,
                        delay => ScrollSettling.Wait(context.Cancellation, delay),
                        context.Check,
                        maxWaitMs: maxWaitMs);
                    if (!retained)
                    {
                        if (!window.IsCurrent)
                            throw new NativeFailure("WINDOW_CHANGED", "The selected window is no longer available; read fresh application state");
                        throw new NativeFailure("SELECTION_CHANGED", "The control did not retain the requested selection; read fresh state");
                    }
                }
                finally { Cleanup(); }
            }
            return (Perform, Cleanup);
        }
        catch
        {
            selectedLease?.Dispose();
            patternLease?.Dispose();
            throw;
        }
    }

    private ComLease<object> RequireCurrentPattern(int patternId, Guid iid, RequestContext context)
    {
        var lease = TryGetCurrentPattern<object>(patternId, iid, context);
        if (!lease.HasValue)
        {
            lease.Dispose();
            throw new NativeFailure("UNSUPPORTED", "The control does not expose this accessibility action");
        }
        return lease;
    }

    private ComLease<T> RequireCurrentPattern<T>(int patternId, Guid iid, RequestContext context) where T : class
    {
        var lease = TryGetCurrentPattern<T>(patternId, iid, context);
        if (!lease.HasValue)
        {
            lease.Dispose();
            throw new NativeFailure("UNSUPPORTED", "The control does not expose this accessibility action");
        }
        return lease;
    }

    private ComLease<T> TryGetCurrentPattern<T>(int patternId, Guid iid, RequestContext context) where T : class
    {
        var element = RequireRaw();
        var patternPtr = context.Ax<nint>(() =>
        {
            var riid = iid;
            var hr = ComRawUia.GetCurrentPatternAs(element, patternId, ref riid, out var ptr);
            if (hr == UiaIds.E_NOINTERFACE || hr == UiaIds.UIA_E_NOTSUPPORTED || (hr >= 0 && ptr == 0))
                return 0;
            UiaComErrors.ThrowIfFailed(hr);
            return ptr;
        });
        if (patternPtr == 0) return new ComLease<T>(null);
        object rawObj;
        try { rawObj = Marshal.GetUniqueObjectForIUnknown(patternPtr); }
        finally { ComRawUia.Release(patternPtr); }
        if (rawObj is T typed) return new ComLease<T>(typed);
        ComRelease.ReleaseOnce(rawObj);
        throw new NativeFailure("UNSUPPORTED", "The control did not expose the expected accessibility pattern");
    }

    private static bool GetCachedBoolFlag(nint element, int propertyId)
    {
        ComVariant value = default;
        try
        {
            // ignoreDefaultValue: false returns VT_BOOL false instead of VT_UNKNOWN ReservedNotSupportedValue,
            // avoiding COM AddRef + VariantClear overhead for absent pattern flags and IsPassword.
            return ComRawUia.TryReadProperty(element, propertyId, cached: true, out value, ignoreDefaultValue: false)
                && value.TryGetBool() == true;
        }
        finally { value.Clear(); }
    }

    private static bool? GetCachedBool(nint element, int propertyId, bool ignoreDefaultValue = true)
    {
        ComVariant value = default;
        try
        {
            return ComRawUia.TryReadProperty(element, propertyId, cached: true, out value, ignoreDefaultValue) ? value.TryGetBool() : null;
        }
        finally { value.Clear(); }
    }

    private static int? GetCachedInt(nint element, int propertyId)
    {
        ComVariant value = default;
        try
        {
            return ComRawUia.TryReadProperty(element, propertyId, cached: true, out value) ? value.TryGetInt() : null;
        }
        finally { value.Clear(); }
    }

    private static double? GetCachedDouble(nint element, int propertyId)
    {
        ComVariant value = default;
        try
        {
            return ComRawUia.TryReadProperty(element, propertyId, cached: true, out value) ? value.TryGetDouble() : null;
        }
        finally { value.Clear(); }
    }

    private static string? GetCachedString(nint element, int propertyId)
    {
        ComVariant value = default;
        try
        {
            return ComRawUia.TryReadProperty(element, propertyId, cached: true, out value) ? value.TryGetString() : null;
        }
        finally { value.Clear(); }
    }

    private static (double X, double Y, double Width, double Height)? GetCachedBounds(nint element)
    {
        ComVariant value = default;
        try
        {
            return ComRawUia.TryReadProperty(element, UiaIds.BoundingRectangle, cached: true, out value) ? value.TryGetBounds() : null;
        }
        finally { value.Clear(); }
    }

    private static bool? GetCurrentBool(nint element, int propertyId, RequestContext context) =>
        context.Ax(() =>
        {
            ComVariant value = default;
            try
            {
                return ComRawUia.TryReadProperty(element, propertyId, cached: false, out value) ? value.TryGetBool() : null;
            }
            finally { value.Clear(); }
        });
}
