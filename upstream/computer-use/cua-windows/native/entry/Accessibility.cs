// One traversal owns both the disclosed RuntimeIds and their retained UI Automation elements.
using System.Collections;
using System.Globalization;
using System.Text;
using System.Windows.Automation;
using System.Windows.Automation.Text;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal enum UiaReadMode
{
    Legacy,
    ComWide,
    ComAll,
}

/// <summary>A retained element of a snapshot. <c>ObservedCenter</c> is the center of its bounding rectangle in the
/// physical pixels of its window when the snapshot was read, or null when it had no bounds.</summary>
internal sealed record ElementReference(IUiaElement Element, WindowState Window, (double X, double Y)? ObservedCenter);
internal sealed record Snapshot(string Id, nint Scope, WindowState[] Windows, IReadOnlyDictionary<string, ElementReference> Elements, SnapshotBaseline Baseline, SnapshotResources Resources);

internal static class Accessibility
{
    // Internal compile-time default; kept Legacy in B1 until B2 validation authorizes cutover.
    private static readonly UiaReadMode DefaultReadMode = UiaReadMode.Legacy;

    private static bool ShouldUseCom(TreeReadStrategy strategy) => DefaultReadMode switch
    {
        UiaReadMode.ComAll => true,
        UiaReadMode.ComWide => strategy != TreeReadStrategy.ElementWalker,
        _ => false,
    };

    private static readonly AutomationProperty[] Properties = [
        AutomationElement.ControlTypeProperty, AutomationElement.NameProperty, AutomationElement.HelpTextProperty,
        AutomationElement.AutomationIdProperty, AutomationElement.IsEnabledProperty,
        AutomationElement.HasKeyboardFocusProperty, AutomationElement.IsPasswordProperty,
        AutomationElement.BoundingRectangleProperty,
        ValuePattern.ValueProperty, ValuePattern.IsReadOnlyProperty,
        RangeValuePattern.ValueProperty, RangeValuePattern.IsReadOnlyProperty, SelectionItemPattern.IsSelectedProperty,
        TogglePattern.ToggleStateProperty, ExpandCollapsePattern.ExpandCollapseStateProperty,
    ];

    internal static object State(AppState app, nint selected, int maximumElements, int maximumDepth,
        bool includeMenus, bool details, bool showDiff, WindowNotifications? notifications, RequestContext context)
    {
        var all = Windows.Refresh(app, context);
        var target = Windows.Resolve(app, selected, context);
        if (!all.Any(window => window.Id == target.Id)) all = [.. all, target];
        var targets = new[] { target };
        var previous = app.Snapshots.GetValueOrDefault(selected);
        NotificationBatch? batch = null;
        if (!showDiff && notifications != null) context.Ax(() => { notifications.Stop(); return true; });
        var geometry = target.Geometry(app, context);
        var metrics = new WindowMetrics(geometry.Pixels.Width, geometry.Pixels.Height, geometry.Dpi);
        var scrollGeneration = target.ScrollGeneration;
        var actionGeneration = target.ActionGeneration;
        var recentlyScrolled = target.WasScrolledWithin();
        List<string>? rows = null;
        Dictionary<string, string?>? eventRows = null;
        IReadOnlyDictionary<string, ElementReference> elements;
        SnapshotResources? walkedResources = null;
        SnapshotResources? snapshotResources = null;
        var addedRefToPrevious = false;
        var published = false;
        var bytes = 0;
        void Add(string row)
        {
            rows ??= new List<string>();
            bytes += Encoding.UTF8.GetByteCount(row) + (rows.Count == 0 ? 0 : 1);
            if (bytes > context.Config.MaxResponseBytes) throw new NativeFailure("NATIVE_RESPONSE_LIMIT", "Accessibility text exceeds the response limit; select a narrower window or reduce traversal limits");
            rows.Add(row);
        }
        TreeReadOutcome outcome;
        string? rootRuntimeId;
        var usedFastPath = false;
        var usedCom = false;
        AutomationElement? plainRoot = null;
        AutomationElement GetLegacyRoot() => plainRoot ??= AutomationElement.FromHandle(target.Handle);
        try
        {
            try
            {
                if (showDiff)
                {
                    batch = context.Ax(() => notifications!.Begin(GetLegacyRoot,
                        new(target, maximumElements, maximumDepth, includeMenus, details), previous?.Id, Properties));
                }
                var decision = DiffFastPath.TryReuseBaseline(
                    showDiff, batch, previous?.Baseline,
                    new(selected, metrics, scrollGeneration, recentlyScrolled, actionGeneration),
                    () => target.IsCurrent,
                    () =>
                    {
                        if (DefaultReadMode != UiaReadMode.Legacy || (previous?.Resources.IsComBacked ?? false))
                        {
                            using var rootLease = context.Ax(() => ComUiaClient.Current.ElementFromHandle(target.Handle));
                            return context.Ax(() =>
                            {
                                var hr = rootLease.Value.GetRuntimeId(out var psa);
                                UiaComErrors.ThrowIfFailed(hr);
                                return OleAut32.ReadAndDestroyIntSafeArray(psa);
                            });
                        }
                        return context.Ax(() => GetLegacyRoot().GetRuntimeId());
                    },
                    context.Check);
                if (decision.UsedFastPath)
                {
                    if (!previous!.Resources.TryAddRef())
                        throw new NativeFailure("STALE_SNAPSHOT", "Read fresh AX state before reusing this snapshot");
                    addedRefToPrevious = true;
                    snapshotResources = previous.Resources;
                    usedFastPath = true;
                    usedCom = previous.Resources.IsComBacked;
                    rootRuntimeId = decision.RootRuntimeId;
                    elements = previous.Elements;
                    outcome = default;
                }
                else
                {
                    if (batch?.Notices is { Length: > 0 } notices)
                    {
                        eventRows = new Dictionary<string, string?>(StringComparer.Ordinal);
                        foreach (var notice in notices)
                            if (notice.Id is { } id) eventRows.TryAdd(id, null);
                    }
                    var hasNotices = batch is { Notices: null } || batch is { Notices.Length: > 0 };
                    if (hasNotices) target.ObserveTreeHint(null);
                    var sizeHint = !recentlyScrolled && !hasNotices
                        ? target.TryGetTreeSizeHint(metrics, scrollGeneration, actionGeneration, includeMenus, previous?.Baseline.RootRuntimeId)
                        : null;
                    var plannedStrategy = AccessibilityTreeRead.ApplySizeHint(
                        AccessibilityTreeRead.SelectStrategy(maximumElements, maximumDepth),
                        maximumElements, maximumDepth, sizeHint);
                    usedCom = ShouldUseCom(plannedStrategy);
                    var walkedElements = new Dictionary<string, ElementReference>(StringComparer.Ordinal);
                    if (usedCom)
                    {
                        ComOwnershipTracker.RecordComRead();
                        var comResources = new SnapshotResources(context.Mta.EnqueueRelease, trackCom: true);
                        walkedResources = comResources;
                        snapshotResources = comResources;
                        var retainedCom = new HashSet<IDisposable>();
                        var rootFetchCount = 0;
                        var comAdapter = new AccessibilityTreeAdapter<ComUiaElement>(
                            FetchRoot: strategy =>
                            {
                                if (++rootFetchCount > 1) ComOwnershipTracker.RecordComFallback();
                                var raw = context.Ax(() => ComUiaClient.Current.ElementFromHandleBuildCache(target.Handle, strategy));
                                var elem = new ComUiaElement(raw);
                                comResources.Track(elem);
                                return elem;
                            },
                            IsWindowCurrent: () => target.IsCurrent,
                            TryCachedChildren: (ComUiaElement element, out IReadOnlyList<ComUiaElement>? children) =>
                                element.TryGetCachedChildren(comResources, out children),
                            FirstChildLive: element =>
                            {
                                var raw = context.Ax(() => ComUiaClient.Current.FirstChildBuildCache(
                                    GetComElement(element)));
                                if (raw is null) return null;
                                var child = new ComUiaElement(raw);
                                comResources.Track(child);
                                return child;
                            },
                            NextSiblingLive: element =>
                            {
                                var raw = context.Ax(() => ComUiaClient.Current.NextSiblingBuildCache(
                                    GetComElement(element)));
                                if (raw is null) return null;
                                var sibling = new ComUiaElement(raw);
                                comResources.Track(sibling);
                                return sibling;
                            },
                            TryCachedRuntimeId: element => element.TryGetCachedRuntimeId(),
                            ReadLiveRuntimeId: element => element.GetLiveRuntimeId(context),
                            ReadNode: element => element.ReadNode(context),
                            IsDisappeared: error => error is ElementNotAvailableException,
                            Check: context.Check);
                        outcome = AccessibilityTreeRead.Walk(comAdapter, maximumElements, maximumDepth, includeMenus, details, Add,
                            (runtimeId, element, row) =>
                            {
                                (double X, double Y)? center = element.TryGetCachedBounds() is { } bounds
                                    ? (bounds.X + bounds.Width / 2 - geometry.Pixels.Left, bounds.Y + bounds.Height / 2 - geometry.Pixels.Top) : null;
                                walkedElements.Add(runtimeId, new(element, target, center));
                                retainedCom.Add(element);
                                if (eventRows is not null && eventRows.ContainsKey(runtimeId)) eventRows[runtimeId] = row[2..];
                            },
                            sizeHint: sizeHint);
                        comResources.TrimTo(retainedCom);
                    }
                    else
                    {
                        ComOwnershipTracker.RecordLegacyRead();
                        var legacyResources = new SnapshotResources(null, trackCom: false);
                        walkedResources = legacyResources;
                        snapshotResources = legacyResources;
                        CacheRequest? elementCache = null;
                        CacheRequest ElementCache() => elementCache ??= CreateCache(TreeScope.Element);
                        var adapter = new AccessibilityTreeAdapter<AutomationElement>(
                            FetchRoot: strategy => strategy switch
                            {
                                TreeReadStrategy.Subtree => context.Ax(() => GetLegacyRoot().GetUpdatedCache(CreateCache(TreeScope.Element | TreeScope.Subtree))),
                                TreeReadStrategy.ElementAndChildren => context.Ax(() => GetLegacyRoot().GetUpdatedCache(CreateCache(TreeScope.Element | TreeScope.Children))),
                                _ => context.Ax(() => GetLegacyRoot().GetUpdatedCache(ElementCache())),
                            },
                            IsWindowCurrent: () => target.IsCurrent,
                            TryCachedChildren: TryReadCachedChildren,
                            FirstChildLive: element => context.Ax(() => TreeWalker.ControlViewWalker.GetFirstChild(element, ElementCache())),
                            NextSiblingLive: element => context.Ax(() => TreeWalker.ControlViewWalker.GetNextSibling(element, ElementCache())),
                            TryCachedRuntimeId: TryReadCachedRuntimeId,
                            ReadLiveRuntimeId: element => context.Ax(element.GetRuntimeId),
                            ReadNode: element => Read(element, target, geometry, context),
                            IsDisappeared: error => error is ElementNotAvailableException,
                            Check: context.Check);
                        outcome = AccessibilityTreeRead.Walk(adapter, maximumElements, maximumDepth, includeMenus, details, Add,
                            (runtimeId, element, row) =>
                            {
                                (double X, double Y)? center = Property(element, AutomationElement.BoundingRectangleProperty) is System.Windows.Rect { IsEmpty: false } bounds
                                    ? (bounds.X + bounds.Width / 2 - geometry.Pixels.Left, bounds.Y + bounds.Height / 2 - geometry.Pixels.Top) : null;
                                walkedElements.Add(runtimeId, new(new LegacyUiaElement(element), target, center));
                                if (eventRows is not null && eventRows.ContainsKey(runtimeId)) eventRows[runtimeId] = row[2..];
                            },
                            sizeHint: sizeHint);
                    }
                    rootRuntimeId = outcome.RootRuntimeId;
                    elements = walkedElements;
                }
            }
            catch (ElementNotAvailableException) { throw new NativeFailure("STALE_SNAPSHOT", "The window's accessibility root disappeared; read fresh state without repeating input"); }
            var after = target.Geometry(app, context);
            var afterMetrics = new WindowMetrics(after.Pixels.Width, after.Pixels.Height, after.Dpi);
            if (afterMetrics != metrics)
                throw new NativeFailure("WINDOW_CHANGED", "The window changed during AX observation; read fresh state");
            var truncated = outcome.Truncated;
            var hasUnreadableElements = outcome.HasUnreadableElements;
            // A partial tree is shown in full and never becomes the baseline of a later diff.
            var complete = !truncated && !hasUnreadableElements;
            if (truncated) Add($"[truncated: maxElements={maximumElements}, maxDepth={maximumDepth}]");
            DesktopSession.RequireInteractive();
            var descriptions = Windows.DescribeAll(app, all, context);
            if (!descriptions.Windows.Any(window => window.Id == selected))
                throw new NativeFailure("WINDOW_CHANGED", "The selected window disappeared during observation; read fresh application state");
            var baseline = new SnapshotBaseline(complete, selected, target.Id, targets.Length, afterMetrics, rootRuntimeId, scrollGeneration, actionGeneration);
            var snapshot = new Snapshot(Guid.NewGuid().ToString("N"), selected, targets, elements, baseline, snapshotResources!);
            var tree = usedFastPath
                ? NotificationBatch.EmptyMessage
                : DiffFastPath.FormatWalkedTree(
                    batch,
                    id => eventRows?.GetValueOrDefault(id),
                    id => previous!.Elements.ContainsKey(id),
                    rows is null ? "" : string.Join('\n', rows),
                    !complete);
            var result = new
            {
                appHandle = app.Handle, windowId = selected.ToString(CultureInfo.InvariantCulture),
                focusedWindowId = Windows.Focused(app, descriptions.Windows)?.Id.ToString(CultureInfo.InvariantCulture),
                snapshotId = snapshot.Id, tree, windows = descriptions.Values, truncated, hasUnreadableElements,
            };
            context.Check();
            app.SetSnapshot(selected, snapshot);
            published = true;
            if (showDiff && complete) notifications!.LastSnapshot = snapshot.Id;
            if (!usedFastPath)
            {
                if (complete && rootRuntimeId is { Length: > 0 } hintRootId && outcome.VisitedCount > 0 && outcome.MaxDepth > 0)
                    target.ObserveTreeHint(new(outcome.VisitedCount, outcome.MaxDepth, afterMetrics, hintRootId, scrollGeneration, actionGeneration, includeMenus));
                else if (hasUnreadableElements)
                    target.ObserveTreeHint(null);
            }
            target.Observe(after);
            _ = usedCom;
            return result;
        }
        finally
        {
            if (!published)
            {
                if (addedRefToPrevious) previous!.Resources.Release();
                else walkedResources?.Release(aborted: true);
            }
        }
    }

    private static IUIAutomationElement GetComElement(ComUiaElement element) => element.RawElement;

    private static CacheRequest CreateCache(TreeScope scope)
    {
        var cache = new CacheRequest
        {
            AutomationElementMode = AutomationElementMode.Full,
            TreeScope = scope,
            TreeFilter = Automation.ControlViewCondition,
        };
        cache.Add(AutomationElement.RuntimeIdProperty);
        foreach (var property in Properties) cache.Add(property);
        foreach (var pattern in PatternActions.Patterns) cache.Add(pattern.Available);
        return cache;
    }

    private static int[]? TryReadCachedRuntimeId(AutomationElement element)
    {
        try { return Property(element, AutomationElement.RuntimeIdProperty) as int[]; }
        catch (InvalidOperationException) { return null; }
    }

    private static bool TryReadCachedChildren(AutomationElement element, out IReadOnlyList<AutomationElement>? children)
    {
        try
        {
            var items = element.CachedChildren;
            children = items.Count == 0 ? Array.Empty<AutomationElement>() : new CachedElementList(items);
            return true;
        }
        catch (InvalidOperationException)
        {
            children = null;
            return false;
        }
    }

    private sealed class CachedElementList(AutomationElementCollection items) : IReadOnlyList<AutomationElement>
    {
        public int Count => items.Count;
        public AutomationElement this[int index] => items[index];
        public IEnumerator<AutomationElement> GetEnumerator()
        {
            for (var i = 0; i < items.Count; i++) yield return items[i];
        }
        IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();
    }

    private static object Property(AutomationElement element, AutomationProperty property) => element.GetCachedPropertyValue(property, true);
    private static bool Flag(AutomationElement element, AutomationProperty property) => Property(element, property) is true;
    private static string Text(AutomationElement element, AutomationProperty property) => Property(element, property) as string ?? "";

    private static AccessibilityNode Read(AutomationElement element, WindowState window, WindowGeometry geometry, RequestContext context)
    {
        var type = Property(element, AutomationElement.ControlTypeProperty) as ControlType;
        List<string>? patternNames = null;
        foreach (var pattern in PatternActions.Patterns)
        {
            if (Flag(element, pattern.Available)) (patternNames ??= new List<string>(4)).Add(pattern.Name);
        }
        var password = Flag(element, AutomationElement.IsPasswordProperty);
        string? value = null;
        var hasValue = false;
        string? writable = type == ControlType.Edit || type == ControlType.Document ? "unknown" : null;
        if (Flag(element, AutomationElement.IsValuePatternAvailableProperty))
        {
            hasValue = true;
            if (!password) value = Property(element, ValuePattern.ValueProperty) as string;
            writable = Property(element, ValuePattern.IsReadOnlyProperty) is bool readOnly ? readOnly ? "false" : "true" : "unknown";
        }
        else if (Flag(element, AutomationElement.IsRangeValuePatternAvailableProperty))
        {
            hasValue = true;
            if (Property(element, RangeValuePattern.ValueProperty) is double number) value = number.ToString("G", CultureInfo.InvariantCulture);
            writable = Property(element, RangeValuePattern.IsReadOnlyProperty) is bool readOnly ? readOnly ? "false" : "true" : "unknown";
        }
        else if (Property(element, TogglePattern.ToggleStateProperty) is ToggleState toggle)
        {
            hasValue = true; value = toggle == ToggleState.Indeterminate ? "mixed" : toggle == ToggleState.On ? "true" : "false";
        }
        bool? selectionWritable = null;
        var hasSelection = false;
        TextMatch? selection = null;
        string? selectedText = null;
        if (!password && Flag(element, AutomationElement.IsTextPatternAvailableProperty))
        {
            var text = context.Ax(() => (TextPattern)element.GetCurrentPattern(TextPattern.Pattern));
            var document = context.Ax(() => text.DocumentRange);
            value = context.Ax(() => document.GetText(context.Config.MaxResponseBytes));
            hasValue = true;
            selectionWritable = context.Ax(() => text.SupportedTextSelection) != SupportedTextSelection.None;
            hasSelection = true;
            var ranges = context.Ax(text.GetSelection);
            if (ranges.Length == 1)
            {
                var prefix = context.Ax(document.Clone);
                context.Ax(() => { prefix.MoveEndpointByRange(TextPatternRangeEndpoint.End, ranges[0], TextPatternRangeEndpoint.Start); return true; });
                var start = context.Ax(() => prefix.GetText(context.Config.MaxResponseBytes)).Length;
                selectedText = context.Ax(() => ranges[0].GetText(context.Config.MaxResponseBytes));
                selection = new(start, selectedText.Length);
            }
        }
        var bounds = Property(element, AutomationElement.BoundingRectangleProperty) is System.Windows.Rect rectangle && !rectangle.IsEmpty
            ? ((double, double, double, double)?)(rectangle.X, rectangle.Y, rectangle.Width, rectangle.Height) : null;
        var expanded = Property(element, ExpandCollapsePattern.ExpandCollapseStateProperty) is ExpandCollapseState state
            ? state == ExpandCollapseState.Expanded ? true : state == ExpandCollapseState.Collapsed ? false : (bool?)null : null;
        return new()
        {
            ControlType = ControlTypeName(type), Name = Text(element, AutomationElement.NameProperty), HelpText = Text(element, AutomationElement.HelpTextProperty),
            AutomationId = Text(element, AutomationElement.AutomationIdProperty),
            Value = value, HasValue = hasValue, ValueWritable = writable,
            Enabled = Property(element, AutomationElement.IsEnabledProperty) as bool?, Focused = Property(element, AutomationElement.HasKeyboardFocusProperty) as bool?,
            Selected = Property(element, SelectionItemPattern.IsSelectedProperty) as bool?, Expanded = expanded,
            HasSelection = hasSelection, Selection = selection, SelectedText = selectedText, SelectionWritable = selectionWritable,
            Patterns = patternNames is null ? [] : patternNames.ToArray(), Bounds = bounds,
        };
    }

    private static string ControlTypeName(ControlType? type)
    {
        if (type == ControlType.Edit) return nameof(ControlType.Edit);
        if (type == ControlType.Document) return nameof(ControlType.Document);
        if (type == ControlType.Button) return nameof(ControlType.Button);
        if (type == ControlType.CheckBox) return nameof(ControlType.CheckBox);
        if (type == ControlType.RadioButton) return nameof(ControlType.RadioButton);
        if (type == ControlType.Text) return nameof(ControlType.Text);
        if (type == ControlType.Window) return nameof(ControlType.Window);
        if (type == ControlType.MenuBar) return nameof(ControlType.MenuBar);
        if (type == ControlType.Menu) return nameof(ControlType.Menu);
        if (type == ControlType.MenuItem) return nameof(ControlType.MenuItem);
        if (type == ControlType.ComboBox) return nameof(ControlType.ComboBox);
        if (type == ControlType.List) return nameof(ControlType.List);
        if (type == ControlType.ListItem) return nameof(ControlType.ListItem);
        if (type == ControlType.Tree) return nameof(ControlType.Tree);
        if (type == ControlType.TreeItem) return nameof(ControlType.TreeItem);
        if (type == ControlType.Tab) return nameof(ControlType.Tab);
        if (type == ControlType.TabItem) return nameof(ControlType.TabItem);
        if (type == ControlType.Slider) return nameof(ControlType.Slider);
        if (type == ControlType.Spinner) return nameof(ControlType.Spinner);
        if (type == ControlType.ScrollBar) return nameof(ControlType.ScrollBar);
        if (type == ControlType.Image) return nameof(ControlType.Image);
        if (type == ControlType.Hyperlink) return nameof(ControlType.Hyperlink);
        if (type == ControlType.Table) return nameof(ControlType.Table);
        if (type == ControlType.DataGrid) return nameof(ControlType.DataGrid);
        if (type == ControlType.Group) return nameof(ControlType.Group);
        return "Other";
    }

    internal static ElementReference Element(AppState app, WindowState window, string snapshotId, string elementId,
        RequestContext context)
    {
        window.Geometry(app, context);
        if (!app.Snapshots.TryGetValue(window.Id, out var snapshot) || snapshot.Id != snapshotId
            || snapshot.Windows.Length != 1 || snapshot.Windows[0].Id != window.Id)
            throw new NativeFailure("STALE_SNAPSHOT", "Read fresh AX state before using element identifiers");
        if (!snapshot.Elements.TryGetValue(elementId, out var element)) throw new NativeFailure("INVALID_ELEMENT", "Use an elementId from this snapshot");
        if (element.Window.Id != window.Id)
            throw new NativeFailure("STALE_SNAPSHOT", "The element belongs to another window; read fresh AX state");
        return element;
    }

    internal static (ElementReference Element, SnapshotPin Pin) PinElement(AppState app, WindowState window, string snapshotId, string elementId,
        RequestContext context)
    {
        window.Geometry(app, context);
        if (!app.Snapshots.TryGetValue(window.Id, out var snapshot) || snapshot.Id != snapshotId
            || snapshot.Windows.Length != 1 || snapshot.Windows[0].Id != window.Id)
            throw new NativeFailure("STALE_SNAPSHOT", "Read fresh AX state before using element identifiers");
        if (!snapshot.Elements.TryGetValue(elementId, out var element)) throw new NativeFailure("INVALID_ELEMENT", "Use an elementId from this snapshot");
        if (element.Window.Id != window.Id)
            throw new NativeFailure("STALE_SNAPSHOT", "The element belongs to another window; read fresh AX state");
        var pin = SnapshotPin.TryCreate(snapshot.Resources)
            ?? throw new NativeFailure("STALE_SNAPSHOT", "Read fresh AX state before using element identifiers");
        return (element, pin);
    }

    internal static void RequireSnapshot(AppState app, string snapshotId, nint windowId)
    {
        if (!app.Snapshots.TryGetValue(windowId, out var snapshot) || snapshot.Id != snapshotId
            || snapshot.Windows.Length != 1 || snapshot.Windows[0].Id != windowId)
            throw new NativeFailure("STALE_SNAPSHOT", "Use a fresh observation from this window");
    }
}
