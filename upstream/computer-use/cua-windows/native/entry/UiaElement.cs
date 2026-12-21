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

internal sealed class ComUiaElement : IUiaElement, IDisposable
{
    private IUIAutomationElement? raw;

    internal ComUiaElement(IUIAutomationElement element)
    {
        raw = element ?? throw new ArgumentNullException(nameof(element));
        ComOwnershipTracker.ElementAcquired();
    }

    internal IUIAutomationElement RawElement => RequireRaw();

    private IUIAutomationElement RequireRaw() =>
        Volatile.Read(ref raw) ?? throw new ElementNotAvailableException();

    public void Dispose()
    {
        var owned = Interlocked.Exchange(ref raw, null);
        if (owned is null) return;
        try { ComRelease.ReleaseOnce(owned); }
        finally { ComOwnershipTracker.ElementReleased(); }
    }

    internal int[]? TryGetCachedRuntimeId()
    {
        var element = RequireRaw();
        ComVariant value = default;
        try
        {
            var hr = element.GetCachedPropertyValueEx(UiaIds.RuntimeId, ignoreDefaultValue: 1, out value);
            if (hr == UiaIds.E_INVALIDARG || hr == UiaIds.UIA_E_INVALIDOPERATION || hr == UiaIds.UIA_E_NOTSUPPORTED)
                return null;
            UiaComErrors.ThrowIfFailed(hr);
            return value.TryGetIntArray();
        }
        finally { value.Clear(); }
    }

    internal (double X, double Y, double Width, double Height)? TryGetCachedBounds() =>
        GetCachedBounds(RequireRaw());

    internal bool TryGetCachedChildren(SnapshotResources owner, out IReadOnlyList<ComUiaElement>? children)
    {
        var element = RequireRaw();
        if (!ComUiaCache.TryGetCachedChildrenRaw(element, out var rawArray))
        {
            children = null;
            return false;
        }
        if (rawArray is null)
        {
            children = Array.Empty<ComUiaElement>();
            return true;
        }
        using var arrayLease = new ComLease<IUIAutomationElementArray>(rawArray);
        UiaComErrors.ThrowIfFailed(arrayLease.Value.get_Length(out var length));
        if (length == 0)
        {
            children = Array.Empty<ComUiaElement>();
            return true;
        }
        var items = new ComUiaElement[length];
        for (var i = 0; i < length; i++)
        {
            UiaComErrors.ThrowIfFailed(arrayLease.Value.GetElement(i, out var childRaw));
            if (childRaw is null) throw new ElementNotAvailableException();
            var child = new ComUiaElement(childRaw);
            owner.Track(child);
            items[i] = child;
        }
        children = items;
        return true;
    }

    internal AccessibilityNode ReadNode(RequestContext context)
    {
        var element = RequireRaw();
        var typeId = GetCachedInt(element, UiaIds.ControlType);
        List<string>? patternNames = null;
        foreach (var pattern in PatternActions.Patterns)
        {
            if (GetCachedBool(element, pattern.AvailablePropertyId) == true)
                (patternNames ??= new List<string>(4)).Add(pattern.Name);
        }
        var password = GetCachedBool(element, UiaIds.IsPassword) == true;
        string? value = null;
        var hasValue = false;
        string? writable = typeId == UiaIds.EditControlType || typeId == UiaIds.DocumentControlType ? "unknown" : null;
        if (GetCachedBool(element, UiaIds.IsValuePatternAvailable) == true)
        {
            hasValue = true;
            if (!password) value = GetCachedString(element, UiaIds.ValueValue);
            writable = GetCachedBool(element, UiaIds.ValueIsReadOnly) is bool readOnly ? (readOnly ? "false" : "true") : "unknown";
        }
        else if (GetCachedBool(element, UiaIds.IsRangeValuePatternAvailable) == true)
        {
            hasValue = true;
            if (GetCachedDouble(element, UiaIds.RangeValueValue) is double number)
                value = number.ToString("G", CultureInfo.InvariantCulture);
            writable = GetCachedBool(element, UiaIds.RangeValueIsReadOnly) is bool readOnly ? (readOnly ? "false" : "true") : "unknown";
        }
        else if (GetCachedInt(element, UiaIds.ToggleState) is int toggle && toggle is 0 or 1 or 2)
        {
            hasValue = true;
            value = toggle == 2 ? "mixed" : toggle == 1 ? "true" : "false";
        }
        bool? selectionWritable = null;
        var hasSelection = false;
        TextMatch? selection = null;
        string? selectedText = null;
        if (!password && GetCachedBool(element, UiaIds.IsTextPatternAvailable) == true)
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
                using var prefix = new ComLease<IUIAutomationTextRange>(context.Ax(() => UiaComErrors.Call(() =>
                {
                    document.Value.Clone(out var cloned);
                    return cloned ?? throw new ElementNotAvailableException();
                })));
                context.Ax(() => UiaComErrors.Call(() =>
                {
                    prefix.Value.MoveEndpointByRange((int)TextPatternRangeEndpoint.End, selectedRange.Value, (int)TextPatternRangeEndpoint.Start);
                    return true;
                }));
                var start = context.Ax(() => UiaComErrors.Call(() =>
                {
                    prefix.Value.GetText(maxLen, out var text);
                    return (text ?? "").Length;
                }));
                selectedText = context.Ax(() => UiaComErrors.Call(() =>
                {
                    selectedRange.Value.GetText(maxLen, out var text);
                    return text ?? "";
                }));
                selection = new(start, selectedText.Length);
            }
        }
        var bounds = GetCachedBounds(element);
        var expanded = GetCachedInt(element, UiaIds.ExpandCollapseState) is int state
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
            Enabled = GetCachedBool(element, UiaIds.IsEnabled),
            Focused = GetCachedBool(element, UiaIds.HasKeyboardFocus),
            Selected = GetCachedBool(element, UiaIds.SelectionItemIsSelected),
            Expanded = expanded,
            HasSelection = hasSelection,
            Selection = selection,
            SelectedText = selectedText,
            SelectionWritable = selectionWritable,
            Patterns = patternNames is null ? [] : patternNames.ToArray(),
            Bounds = bounds,
        };
    }

    public int[]? GetLiveRuntimeId(RequestContext context)
    {
        var element = RequireRaw();
        return context.Ax(() =>
        {
            var hr = element.GetRuntimeId(out var psa);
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
                if (!ComUiaCache.TryReadProperty(element, UiaIds.BoundingRectangle, cached: false, out value))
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
                    context.Ax(() => UiaComErrors.Call(() => { live.Value.SetValue(text); return true; }));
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
        var rawObj = context.Ax(() =>
        {
            var riid = iid;
            var hr = element.GetCurrentPatternAs(patternId, ref riid, out var obj);
            if (hr == UiaIds.E_NOINTERFACE || hr == UiaIds.UIA_E_NOTSUPPORTED || (hr >= 0 && obj is null))
                return null;
            UiaComErrors.ThrowIfFailed(hr);
            return obj;
        });
        if (rawObj is null) return new ComLease<T>(null);
        if (rawObj is T typed) return new ComLease<T>(typed);
        ComRelease.ReleaseOnce(rawObj);
        throw new NativeFailure("UNSUPPORTED", "The control did not expose the expected accessibility pattern");
    }

    private static bool? GetCachedBool(IUIAutomationElement element, int propertyId)
    {
        ComVariant value = default;
        try
        {
            return ComUiaCache.TryReadProperty(element, propertyId, cached: true, out value) ? value.TryGetBool() : null;
        }
        finally { value.Clear(); }
    }

    private static int? GetCachedInt(IUIAutomationElement element, int propertyId)
    {
        ComVariant value = default;
        try
        {
            return ComUiaCache.TryReadProperty(element, propertyId, cached: true, out value) ? value.TryGetInt() : null;
        }
        finally { value.Clear(); }
    }

    private static double? GetCachedDouble(IUIAutomationElement element, int propertyId)
    {
        ComVariant value = default;
        try
        {
            return ComUiaCache.TryReadProperty(element, propertyId, cached: true, out value) ? value.TryGetDouble() : null;
        }
        finally { value.Clear(); }
    }

    private static string? GetCachedString(IUIAutomationElement element, int propertyId)
    {
        ComVariant value = default;
        try
        {
            return ComUiaCache.TryReadProperty(element, propertyId, cached: true, out value) ? value.TryGetString() : null;
        }
        finally { value.Clear(); }
    }

    private static (double X, double Y, double Width, double Height)? GetCachedBounds(IUIAutomationElement element)
    {
        ComVariant value = default;
        try
        {
            return ComUiaCache.TryReadProperty(element, UiaIds.BoundingRectangle, cached: true, out value) ? value.TryGetBounds() : null;
        }
        finally { value.Clear(); }
    }

    private static bool? GetCurrentBool(IUIAutomationElement element, int propertyId, RequestContext context) =>
        context.Ax(() =>
        {
            ComVariant value = default;
            try
            {
                return ComUiaCache.TryReadProperty(element, propertyId, cached: false, out value) ? value.TryGetBool() : null;
            }
            finally { value.Clear(); }
        });
}

internal sealed class LegacyUiaElement(AutomationElement element) : IUiaElement
{
    internal AutomationElement Inner { get; } = element;

    private static T Pattern<T>(AutomationElement element, AutomationPattern pattern, RequestContext context) where T : BasePattern
    {
        object? value = null;
        if (!context.Ax(() => element.TryGetCurrentPattern(pattern, out value)))
            throw new NativeFailure("UNSUPPORTED", "The control does not expose this accessibility action");
        return (T)value!;
    }

    public int[]? GetLiveRuntimeId(RequestContext context) => context.Ax(Inner.GetRuntimeId);

    public ElementBounds? GetCurrentBoundingRectangle(RequestContext context) =>
        ElementBounds.FromRect(context.Ax(() => Inner.Current.BoundingRectangle));

    public string[] GetSupportedActionNames(RequestContext context)
    {
        var supported = context.Ax(Inner.GetSupportedPatterns).ToHashSet();
        return PatternActions.Names(pattern => supported.Contains(pattern.Pattern));
    }

    public Action ResolvePerform(PatternOperations pattern, Action<BasePattern> legacyInvoke, Action<object> comInvoke, RequestContext context)
    {
        var resolved = Pattern<BasePattern>(Inner, pattern.Pattern, context);
        return () => context.Ax(() => { legacyInvoke(resolved); return true; });
    }

    public Action? ResolveInvoke(RequestContext context)
    {
        object? pattern = null;
        if (context.Ax(() => Inner.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)))
            return () => context.Ax(() => { ((InvokePattern)pattern!).Invoke(); return true; });
        if (context.Ax(() => Inner.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)))
            return () => context.Ax(() => { ((SelectionItemPattern)pattern!).Select(); return true; });
        if (context.Ax(() => Inner.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)))
            return () => context.Ax(() => { ((TogglePattern)pattern!).Toggle(); return true; });
        return null;
    }

    public Action ResolveSetValue(JsonElement value, RequestContext context)
    {
        object? pattern = null;
        if (context.Ax(() => Inner.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)))
        {
            var setter = (ValuePattern)pattern!;
            if (context.Ax(() => setter.Current.IsReadOnly)) throw new NativeFailure("UNSUPPORTED", "The control value is read-only");
            var text = value.ValueKind == JsonValueKind.String
                ? value.GetString()! : value.GetDouble().ToString("G", CultureInfo.InvariantCulture);
            return () => context.Ax(() => { setter.SetValue(text); return true; });
        }
        var number = double.NaN;
        if (value.ValueKind == JsonValueKind.Number) { if (!value.TryGetDouble(out number)) number = double.NaN; }
        else if (!double.TryParse(value.GetString(), NumberStyles.Float, CultureInfo.InvariantCulture, out number)) number = double.NaN;
        if (!double.IsFinite(number)) throw new NativeFailure("INVALID_ARGUMENT", "This control requires a finite numeric value");
        var range = Pattern<RangeValuePattern>(Inner, RangeValuePattern.Pattern, context);
        var current = context.Ax(() => range.Current);
        if (current.IsReadOnly || number < current.Minimum || number > current.Maximum)
            throw new NativeFailure("UNSUPPORTED", "The control cannot accept this value");
        return () => context.Ax(() => { range.SetValue(number); return true; });
    }

    public (Action Perform, Action Cleanup) ResolveSelectText(WindowState window, string text, string? prefix, string? suffix,
        string selectionType, RequestContext context)
    {
        var pattern = Pattern<TextPattern>(Inner, TextPattern.Pattern, context);
        if (context.Ax(() => pattern.SupportedTextSelection) == SupportedTextSelection.None)
            throw new NativeFailure("UNSUPPORTED", "The control does not support text selection");
        var isPassword = context.Ax(() => Inner.GetCurrentPropertyValue(AutomationElement.IsPasswordProperty, true)) is true;
        var maxReadLength = context.Config.MaxResponseBytes;
        var document = context.Ax(() => pattern.DocumentRange);
        var value = context.Ax(() => document.GetText(maxReadLength));
        var expected = TextSelection.Find(value, text, prefix, suffix);
        var search = context.Ax(document.Clone);
        TextPatternRange? selected = null;
        while (true)
        {
            context.Check();
            var found = context.Ax(() => search.FindText(text, false, false));
            if (found is null) break;
            var before = context.Ax(document.Clone);
            context.Ax(() => { before.MoveEndpointByRange(TextPatternRangeEndpoint.End, found, TextPatternRangeEndpoint.Start); return true; });
            if (context.Ax(() => before.GetText(maxReadLength)).Length == expected.Start) { selected = found; break; }
            var oldStart = context.Ax(search.Clone);
            context.Ax(() =>
            {
                search.MoveEndpointByRange(TextPatternRangeEndpoint.Start, found, TextPatternRangeEndpoint.Start);
                search.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, 1);
                return true;
            });
            if (context.Ax(() => search.CompareEndpoints(TextPatternRangeEndpoint.Start, oldStart, TextPatternRangeEndpoint.Start)) <= 0) break;
        }
        if (selected is null || context.Ax(() => selected.GetText(maxReadLength)) != text)
            throw new NativeFailure("SELECTION_CHANGED", "The control text changed; read fresh state before selecting");
        if (selectionType == "cursor_before")
            context.Ax(() => { selected.MoveEndpointByRange(TextPatternRangeEndpoint.End, selected, TextPatternRangeEndpoint.Start); return true; });
        else if (selectionType == "cursor_after")
            context.Ax(() => { selected.MoveEndpointByRange(TextPatternRangeEndpoint.Start, selected, TextPatternRangeEndpoint.End); return true; });
        var allowRangeFallback = !isPassword && selectionType == "text" && expected.Length > 0 && value.Length < maxReadLength;
        return (() =>
        {
            context.Ax(() => { selected.Select(); return true; });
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
                    var actual = context.Ax(pattern.GetSelection);
                    if (actual.Length != 1)
                        return new(actual.Length, null, null, null, null, null, false);
                    var startCompare = context.Ax(() => actual[0].CompareEndpoints(TextPatternRangeEndpoint.Start, selected, TextPatternRangeEndpoint.Start));
                    int? endCompare = startCompare == 0
                        ? context.Ax(() => actual[0].CompareEndpoints(TextPatternRangeEndpoint.End, selected, TextPatternRangeEndpoint.End))
                        : null;
                    if (startCompare == 0 && endCompare == 0)
                        return new(1, 0, 0, null, null, null, false);
                    if (!readDetails)
                        return new(1, startCompare, endCompare, null, null, null, false);
                    context.Check();
                    if (!window.IsCurrent)
                        return new(1, startCompare, endCompare, null, null, null, false);
                    var currentDocument = context.Ax(() => pattern.DocumentRange);
                    var currentDocText = context.Ax(() => currentDocument.GetText(maxReadLength));
                    var prefixRange = context.Ax(currentDocument.Clone);
                    context.Ax(() => { prefixRange.MoveEndpointByRange(TextPatternRangeEndpoint.End, actual[0], TextPatternRangeEndpoint.Start); return true; });
                    var prefixText = context.Ax(() => prefixRange.GetText(maxReadLength));
                    var actualText = context.Ax(() => actual[0].GetText(maxReadLength));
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
        }, () => { });
    }
}
