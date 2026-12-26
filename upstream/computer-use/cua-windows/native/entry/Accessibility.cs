// One traversal owns both the disclosed RuntimeIds and their retained UI Automation elements.
using System.Globalization;
using System.Text;
using System.Windows.Automation;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

/// <summary>A retained element of a snapshot. <c>ObservedCenter</c> is the center of its bounding rectangle in the
/// physical pixels of its window when the snapshot was read, or null when it had no bounds.</summary>
internal sealed record ElementReference(IUiaElement Element, WindowState Window, (double X, double Y)? ObservedCenter);
internal sealed record Snapshot(string Id, nint Scope, WindowState[] Windows, IReadOnlyDictionary<string, ElementReference> Elements, SnapshotBaseline Baseline, SnapshotResources Resources)
{
#if CUA_FAST_FORM_GUARD
    internal bool FullRead { get; init; }
#endif
}

internal static class Accessibility
{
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
        var rowCapacity = Math.Min(maximumElements, 64);
        void Add(string row)
        {
            rows ??= new List<string>(rowCapacity);
            bytes += Encoding.UTF8.GetByteCount(row) + (rows.Count == 0 ? 0 : 1);
            if (bytes > context.Config.MaxResponseBytes) throw new NativeFailure("NATIVE_RESPONSE_LIMIT", "Accessibility text exceeds the response limit; select a narrower window or reduce traversal limits");
            rows.Add(row);
        }
        TreeReadOutcome outcome;
        string? rootRuntimeId;
        var usedFastPath = false;
        const bool usedCom = true;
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
                        using var rootLease = context.Ax(() => ComUiaClient.Current.ElementFromHandle(target.Handle));
                        return context.Ax(() =>
                        {
                            var hr = ComRawUia.GetRuntimeId(rootLease.Value, out var psa);
                            UiaComErrors.ThrowIfFailed(hr);
                            return OleAut32.ReadAndDestroyIntSafeArray(psa);
                        });
                    },
                    context.Check);
                if (decision.UsedFastPath)
                {
                    if (!previous!.Resources.TryAddRef())
                        throw new NativeFailure("STALE_SNAPSHOT", "Read fresh AX state before reusing this snapshot");
                    addedRefToPrevious = true;
                    snapshotResources = previous.Resources;
                    usedFastPath = true;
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
                    var initialCapacity = sizeHint is { VisitedCount: > 0 } hint
                        ? Math.Min(hint.VisitedCount, maximumElements)
                        : Math.Min(maximumElements, 64);
                    rowCapacity = initialCapacity;
                    var walkedElements = new Dictionary<string, ElementReference>(initialCapacity, StringComparer.Ordinal);
                    ComOwnershipTracker.RecordComRead();
                    var comResources = new SnapshotResources(context.Mta.EnqueueRelease, trackCom: true);
                    walkedResources = comResources;
                    snapshotResources = comResources;
                    var retainedCom = new HashSet<IDisposable>(initialCapacity);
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
                            var raw = context.Ax(() => ComUiaClient.Current.FirstChildBuildCache(element.RawPtr));
                            if (raw == 0) return null;
                            var child = new ComUiaElement(raw);
                            comResources.Track(child);
                            return child;
                        },
                        NextSiblingLive: element =>
                        {
                            var raw = context.Ax(() => ComUiaClient.Current.NextSiblingBuildCache(element.RawPtr));
                            if (raw == 0) return null;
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
            var snapshot = new Snapshot(Guid.NewGuid().ToString("N"), selected, targets, elements, baseline, snapshotResources!)
            {
#if CUA_FAST_FORM_GUARD
                FullRead = !showDiff && complete,
#endif
            };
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
