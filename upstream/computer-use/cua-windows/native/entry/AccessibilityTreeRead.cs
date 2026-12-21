// Strategy selection, cached tree walking, and fail-safe live fallback for UIA observations.
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal enum TreeReadStrategy
{
    ElementWalker,
    ElementAndChildren,
    Subtree,
}

internal delegate bool TryReadCachedChildren<TElement>(TElement element, out IReadOnlyList<TElement>? children) where TElement : class;

internal sealed record AccessibilityTreeAdapter<TElement>(
    Func<TreeReadStrategy, TElement> FetchRoot,
    Func<bool> IsWindowCurrent,
    TryReadCachedChildren<TElement> TryCachedChildren,
    Func<TElement, TElement?> FirstChildLive,
    Func<TElement, TElement?> NextSiblingLive,
    Func<TElement, int[]?> TryCachedRuntimeId,
    Func<TElement, int[]?> ReadLiveRuntimeId,
    Func<TElement, AccessibilityNode> ReadNode,
    Func<Exception, bool> IsDisappeared,
    Action Check) where TElement : class;

internal readonly record struct ObservedTreeSize(int VisitedCount, int MaxDepth);

internal sealed record ObservedTreeHint(
    int VisitedCount,
    int MaxDepth,
    WindowMetrics Metrics,
    string RootRuntimeId,
    long ScrollGeneration,
    long ActionGeneration,
    bool IncludeMenus)
{
    internal ObservedTreeSize? Match(
        WindowMetrics metrics,
        long scrollGeneration,
        long actionGeneration,
        bool includeMenus,
        string? expectedRootRuntimeId)
    {
        if (Metrics != metrics
            || ScrollGeneration != scrollGeneration
            || ActionGeneration != actionGeneration
            || (!IncludeMenus && includeMenus))
            return null;
        if (!string.IsNullOrEmpty(expectedRootRuntimeId)
            && !string.Equals(RootRuntimeId, expectedRootRuntimeId, StringComparison.Ordinal))
            return null;
        return new(VisitedCount, MaxDepth);
    }
}

internal readonly record struct TreeReadOutcome(bool Truncated, bool HasUnreadableElements, string? RootRuntimeId = null, int VisitedCount = 0, int MaxDepth = 0);

internal static class AccessibilityTreeRead
{
    // Narrow reads must not fetch a whole subtree, including on the very first
    // observation (no full-tree sizing pass). D2 can use a single level of cache.
    internal const int SmallElementLimit = 128;
    internal const int BulkMinimum = 256;
    internal const int SmallTreeHintLimit = 256;
    internal const int NarrowHintFloorElements = 33;
    internal const int NarrowHintFloorDepth = 3;
    private const int ShallowDepthLimit = 12;

    internal static TreeReadStrategy SelectStrategy(int maximumElements, int maximumDepth)
    {
        if (maximumElements <= SmallElementLimit || maximumDepth <= 1) return TreeReadStrategy.ElementWalker;
        if (maximumDepth == 2) return TreeReadStrategy.ElementAndChildren;
        // Switching at 65/129 or D4 just moves the cliff. Keep the intermediate
        // band interruptible; wide and default requests still use the batch path.
        if (maximumElements < BulkMinimum || maximumDepth <= ShallowDepthLimit) return TreeReadStrategy.ElementWalker;
        return TreeReadStrategy.Subtree;
    }

    internal static TreeReadStrategy ApplySizeHint(
        TreeReadStrategy strategy,
        int maximumElements,
        int maximumDepth,
        ObservedTreeSize? sizeHint)
    {
        if (strategy != TreeReadStrategy.ElementWalker || sizeHint is not { } observed) return strategy;
        // Never prefetch a full subtree for N<=33 or D<=3 (G1 / P0-A hard invariant).
        if (maximumElements <= NarrowHintFloorElements || maximumDepth <= NarrowHintFloorDepth) return strategy;
        if (observed.VisitedCount <= 0 || observed.VisitedCount > SmallTreeHintLimit) return strategy;
        // Only promote when depth budget reaches the complete tree's observed depth;
        // shallow depth walks (e.g., D4 on a 14-deep 225-node page) remain faster via ElementWalker.
        if (observed.MaxDepth <= 0 || maximumDepth < observed.MaxDepth) return strategy;
        return TreeReadStrategy.Subtree;
    }

    // RPC_E_SERVERCALL_RETRYLATER and UIA_E_ELEMENTNOTAVAILABLE are transient;
    // a generic COMException can just as easily mean denied, timed out or out of memory.
    internal static bool IsTransientProviderError(Exception error) => error is COMException com
        && com.HResult is unchecked((int)0x8001010A) or unchecked((int)0x80040201);

    internal static bool IsPrefetchFallbackException(Exception error) =>
        error is ElementNotAvailableException || IsTransientProviderError(error);

    internal static string? FormatRuntimeId(int[]? parts)
    {
        if (parts is not { Length: > 0 }) return null;
        if (parts.Length == 1) return parts[0].ToString(CultureInfo.InvariantCulture);
        var text = new StringBuilder(parts.Length * 4);
        for (var i = 0; i < parts.Length; i++)
        {
            if (i > 0) text.Append('/');
            AppendInvariantInt(text, parts[i]);
        }
        return text.ToString();
    }

    private static void AppendInvariantInt(StringBuilder text, int value)
    {
        uint mag;
        if (value < 0)
        {
            text.Append('-');
            mag = unchecked(0u - (uint)value);
        }
        else
        {
            mag = (uint)value;
        }
        if (mag < 10u)
        {
            text.Append((char)('0' + mag));
            return;
        }
        var start = text.Length;
        while (mag != 0u)
        {
            var next = mag / 10u;
            text.Append((char)('0' + (mag - next * 10u)));
            mag = next;
        }
        var end = text.Length - 1;
        while (start < end)
        {
            var tmp = text[start];
            text[start] = text[end];
            text[end] = tmp;
            start++;
            end--;
        }
    }

    internal static string RequireRuntimeId(int[]? parts) =>
        FormatRuntimeId(parts)
        ?? throw new NativeFailure("STALE_SNAPSHOT", "An element has no RuntimeId; read fresh state");

    internal static TreeReadOutcome Walk<TElement>(
        AccessibilityTreeAdapter<TElement> adapter,
        int maximumElements,
        int maximumDepth,
        bool includeMenus,
        bool details,
        Action<string> add,
        Action<string, TElement, string> retain,
        Func<Exception, bool>? isPrefetchFallback = null,
        ObservedTreeSize? sizeHint = null) where TElement : class
    {
        adapter.Check();
        var strategy = SelectStrategy(maximumElements, maximumDepth);
        strategy = ApplySizeHint(strategy, maximumElements, maximumDepth, sizeHint);
        var effectiveStrategy = strategy;
        TElement rootElement;
        if (strategy == TreeReadStrategy.ElementWalker)
        {
            rootElement = adapter.FetchRoot(TreeReadStrategy.ElementWalker);
        }
        else
        {
            try
            {
                rootElement = adapter.FetchRoot(strategy);
            }
            catch (Exception error) when (IsPrefetchFallbackException(error) && (isPrefetchFallback?.Invoke(error) ?? true))
            {
                adapter.Check();
                if (!adapter.IsWindowCurrent()) throw;
                adapter.Check();
                effectiveStrategy = TreeReadStrategy.ElementWalker;
                rootElement = adapter.FetchRoot(TreeReadStrategy.ElementWalker);
            }
        }

        var rootNode = new TreeNode<TElement>(rootElement, null, 0, effectiveStrategy, 1);
        string? rootRuntimeId = null;
        var visitedCount = 0;
        var maxDepth = 0;
        var source = new AccessibilitySource<TreeNode<TElement>>(
            node =>
            {
                var isRoot = ReferenceEquals(node, rootNode);
                var id = ResolveRuntimeId(node.Element, adapter, requireNonEmpty: isRoot);
                if (isRoot) rootRuntimeId = id;
                return id;
            },
            node =>
            {
                var read = adapter.ReadNode(node.Element);
                visitedCount++;
                if (node.Depth > maxDepth) maxDepth = node.Depth;
                return read;
            },
            node => FirstChild(node, adapter),
            node => NextSibling(node, adapter),
            adapter.IsDisappeared,
            adapter.Check);

        var traversal = new AccessibilityTraversal<TreeNode<TElement>>(
            source, maximumElements, maximumDepth, includeMenus, details, add,
            (runtimeId, node, row) => retain(runtimeId, node.Element, row));
        traversal.Walk(rootNode);
        return new(traversal.Truncated, traversal.HasUnreadableElements, rootRuntimeId, visitedCount, maxDepth);
    }

    private static string? ResolveRuntimeId<TElement>(TElement element, AccessibilityTreeAdapter<TElement> adapter, bool requireNonEmpty) where TElement : class
    {
        var cached = FormatRuntimeId(adapter.TryCachedRuntimeId(element));
        if (cached is not null) return cached;
        var live = adapter.ReadLiveRuntimeId(element);
        return requireNonEmpty ? RequireRuntimeId(live) : FormatRuntimeId(live);
    }

    private static TreeNode<TElement>? FirstChild<TElement>(TreeNode<TElement> node, AccessibilityTreeAdapter<TElement> adapter) where TElement : class
    {
        if (node.CacheScope != TreeReadStrategy.ElementWalker
            && adapter.TryCachedChildren(node.Element, out var children) && children is not null)
        {
            var childScope = node.CacheScope == TreeReadStrategy.Subtree
                ? TreeReadStrategy.Subtree
                : TreeReadStrategy.ElementWalker;
            return children.Count == 0
                ? null
                : new TreeNode<TElement>(children[0], children, 0, childScope, node.Depth + 1);
        }
        var live = adapter.FirstChildLive(node.Element);
        return live is null ? null : new TreeNode<TElement>(live, null, 0, TreeReadStrategy.ElementWalker, node.Depth + 1);
    }

    private static TreeNode<TElement>? NextSibling<TElement>(TreeNode<TElement> node, AccessibilityTreeAdapter<TElement> adapter) where TElement : class
    {
        if (node.CachedSiblings is { } siblings)
        {
            var nextIndex = node.SiblingIndex + 1;
            return nextIndex < siblings.Count
                ? new TreeNode<TElement>(siblings[nextIndex], siblings, nextIndex, node.CacheScope, node.Depth)
                : null;
        }
        var live = adapter.NextSiblingLive(node.Element);
        return live is null ? null : new TreeNode<TElement>(live, null, 0, TreeReadStrategy.ElementWalker, node.Depth);
    }

    private sealed class TreeNode<TElement>(
        TElement element,
        IReadOnlyList<TElement>? cachedSiblings,
        int siblingIndex,
        TreeReadStrategy cacheScope,
        int depth) where TElement : class
    {
        internal TElement Element { get; } = element;
        internal IReadOnlyList<TElement>? CachedSiblings { get; } = cachedSiblings;
        internal int SiblingIndex { get; } = siblingIndex;
        internal TreeReadStrategy CacheScope { get; } = cacheScope;
        internal int Depth { get; } = depth;
    }
}
