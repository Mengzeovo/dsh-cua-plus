// Pure checks for accessibility tree prefetch routing, cached traversal, and fail-safe fallback.
using System.Runtime.InteropServices;
using System.Windows.Automation;
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;

internal static class AccessibilityTreeReadChecks
{
    internal static void Run(Action<bool, string> check)
    {
        // Strategy selection by traversal limits (including SmallElementLimit boundary).
        check(AccessibilityTreeRead.SelectStrategy(1, 25) == TreeReadStrategy.ElementWalker,
            "Single-element reads stay on element-only walking");
        check(AccessibilityTreeRead.SelectStrategy(AccessibilityTreeRead.SmallElementLimit, 25) == TreeReadStrategy.ElementWalker,
            "Narrow probes up to SmallElementLimit stay on element-only walking");
        check(AccessibilityTreeRead.SelectStrategy(AccessibilityTreeRead.SmallElementLimit, 2) == TreeReadStrategy.ElementWalker,
            "Narrow depth-2 probes stay on element-only walking");
        check(AccessibilityTreeRead.SelectStrategy(2000, 1) == TreeReadStrategy.ElementWalker,
            "Root-only maxDepth=1 reads avoid subtree prefetch");
        check(AccessibilityTreeRead.SelectStrategy(AccessibilityTreeRead.SmallElementLimit + 1, 2) == TreeReadStrategy.ElementAndChildren,
            "Depth-2 reads above SmallElementLimit prefetch immediate children");
        check(AccessibilityTreeRead.SelectStrategy(2000, 2) == TreeReadStrategy.ElementAndChildren,
            "Default-limit depth-2 reads prefetch immediate children");
        check(AccessibilityTreeRead.SelectStrategy(AccessibilityTreeRead.SmallElementLimit + 1, 3) == TreeReadStrategy.Subtree,
            "Depth>=3 reads above SmallElementLimit use subtree prefetch");
        check(AccessibilityTreeRead.SelectStrategy(2000, 25) == TreeReadStrategy.Subtree,
            "Default reads use subtree prefetch");
        check(AccessibilityTreeRead.SelectStrategy(10000, 60) == TreeReadStrategy.Subtree,
            "Large reads use subtree prefetch");

        // RuntimeId formatting (zero-LINQ single source of truth).
        check(AccessibilityTreeRead.FormatRuntimeId(null) is null, "Null RuntimeId formats to null");
        check(AccessibilityTreeRead.FormatRuntimeId([]) is null, "Empty RuntimeId formats to null");
        check(AccessibilityTreeRead.FormatRuntimeId([42]) == "42", "Single-part RuntimeId formats without separator");
        check(AccessibilityTreeRead.FormatRuntimeId([42, 1234, 7]) == "42/1234/7", "Multi-part RuntimeId formats with slashes");

        // Production prefetch fallback exception whitelist.
        check(AccessibilityTreeRead.IsPrefetchFallbackException(new ElementNotAvailableException()),
            "ElementNotAvailableException allows fallback when window stays current");
        check(AccessibilityTreeRead.IsPrefetchFallbackException(new COMException("transient")),
            "COMException allows fallback when window stays current");
        check(AccessibilityTreeRead.IsPrefetchFallbackException(new InvalidOperationException("uncached")),
            "InvalidOperationException allows fallback when window stays current");
        check(!AccessibilityTreeRead.IsPrefetchFallbackException(new OperationCanceledException()),
            "OperationCanceledException never triggers fallback");
        check(!AccessibilityTreeRead.IsPrefetchFallbackException(new NativeFailure("AX_TIMEOUT", "timeout")),
            "AX_TIMEOUT NativeFailure never triggers fallback");
        check(!AccessibilityTreeRead.IsPrefetchFallbackException(new UnauthorizedAccessException()),
            "UnauthorizedAccessException never triggers fallback");
        check(!AccessibilityTreeRead.IsPrefetchFallbackException(new OutOfMemoryException()),
            "OutOfMemoryException is not masked by fallback");

        // Subtree cached walk uses zero live walker/RuntimeId calls and matches exact traversal semantics.
        {
            var tree = new FakeNode([1], "R",
                new FakeNode([1, 1], "P1",
                    new FakeNode([1, 1, 1], "A"),
                    new FakeNode([1, 1, 2], "B") { CachedIdMissing = true }),
                new FakeNode([1, 2], "Menu", new FakeNode([1, 2, 1], "Secret")) { ControlType = "Menu" },
                new FakeNode([1, 3], "P2",
                    new FakeNode([1, 3, 1], "C")));
            var harness = new FakeAdapter(tree);
            var rows = new List<string>();
            var retained = new List<string>();
            var outcome = AccessibilityTreeRead.Walk(
                harness.Build(), maximumElements: 100, maximumDepth: 10, includeMenus: false, details: false,
                rows.Add, (id, _, _) => retained.Add(id));

            check(!outcome.Truncated && !outcome.HasUnreadableElements,
                "Complete cached subtree reports no truncation or unreadable nodes");
            check(harness.FetchedStrategies.SequenceEqual([TreeReadStrategy.Subtree]),
                "Subtree strategy issues exactly one subtree prefetch");
            check(harness.FirstChildLiveCalls == 0 && harness.NextSiblingLiveCalls == 0,
                "Subtree strategy makes zero live TreeWalker calls");
            check(harness.ReadLiveRuntimeIdCalls == 1,
                "Cached RuntimeId skips live RPC except for the single node missing cached RuntimeId");
            check(rows.SequenceEqual([
                "- [1] Button \"R\"",
                "  - [1/1] Button \"P1\"",
                "    - [1/1/1] Button \"A\"",
                "    - [1/1/2] Button \"B\"",
                "  - [1/2] Menu \"Menu\"",
                "    [menu contents omitted; includeMenus:true]",
                "  - [1/3] Button \"P2\"",
                "    - [1/3/1] Button \"C\"",
            ]), "Subtree cached walk emits exact rows and respects includeMenus=false");
            check(retained.SequenceEqual(["1", "1/1", "1/1/1", "1/1/2", "1/2", "1/3", "1/3/1"]),
                "Subtree cached walk retains only visited non-omitted elements");
        }

        // Subtree walk enforces both maxElements and maxDepth truncation accurately.
        {
            var tree = new FakeNode([1], "R",
                new FakeNode([1, 1], "A",
                    new FakeNode([1, 1, 1], "A1",
                        new FakeNode([1, 1, 1, 1], "A1a"))),
                new FakeNode([1, 2], "B"));
            var harness = new FakeAdapter(tree);
            var rows = new List<string>();
            var byDepth = AccessibilityTreeRead.Walk(
                harness.Build(), maximumElements: 100, maximumDepth: 3, includeMenus: false, details: false,
                rows.Add, (_, _, _) => { });
            check(harness.FetchedStrategies.SequenceEqual([TreeReadStrategy.Subtree])
                && byDepth.Truncated && rows.SequenceEqual([
                    "- [1] Button \"R\"",
                    "  - [1/1] Button \"A\"",
                    "    - [1/1/1] Button \"A1\"",
                    "  - [1/2] Button \"B\"",
                ]), "Subtree walk marks Truncated=true when depth exceeds maxDepth=3");

            // maxElements truncation inside Subtree mode (using > SmallElementLimit limit on a wider tree).
            var wideChildren = Enumerable.Range(1, 40).Select(i => new FakeNode([1, i], "N" + i)).ToArray();
            var wideTree = new FakeNode([1], "R", wideChildren);
            var wideHarness = new FakeAdapter(wideTree);
            var wideRows = new List<string>();
            var byCount = AccessibilityTreeRead.Walk(
                wideHarness.Build(), maximumElements: 35, maximumDepth: 10, includeMenus: false, details: false,
                wideRows.Add, (_, _, _) => { });
            check(wideHarness.FetchedStrategies.SequenceEqual([TreeReadStrategy.Subtree])
                && byCount.Truncated && wideRows.Count == 35 && wideHarness.FirstChildLiveCalls == 0,
                "Subtree walk enforces maxElements truncation accurately with zero live walker calls");
        }

        // maxDepth=1 and maxDepth=2 preserve exact Truncated semantics without subtree prefetch.
        {
            var deepTree = new FakeNode([1], "R",
                new FakeNode([1, 1], "A", new FakeNode([1, 1, 1], "A1")),
                new FakeNode([1, 2], "B"));
            var harness1 = new FakeAdapter(deepTree);
            var rows1 = new List<string>();
            var depth1 = AccessibilityTreeRead.Walk(
                harness1.Build(), maximumElements: 2000, maximumDepth: 1, includeMenus: false, details: false,
                rows1.Add, (_, _, _) => { });
            check(harness1.FetchedStrategies.SequenceEqual([TreeReadStrategy.ElementWalker])
                && depth1.Truncated && rows1.SequenceEqual(["- [1] Button \"R\""]),
                "maxDepth=1 stays on element walker and detects truncation via first child");

            var leafOnly = new FakeNode([1], "R");
            var harnessLeaf = new FakeAdapter(leafOnly);
            var rowsLeaf = new List<string>();
            var depth1Leaf = AccessibilityTreeRead.Walk(
                harnessLeaf.Build(), maximumElements: 2000, maximumDepth: 1, includeMenus: false, details: false,
                rowsLeaf.Add, (_, _, _) => { });
            check(!depth1Leaf.Truncated && rowsLeaf.SequenceEqual(["- [1] Button \"R\""]),
                "maxDepth=1 on childless root reports Truncated=false");

            var harness2 = new FakeAdapter(deepTree);
            var rows2 = new List<string>();
            var depth2 = AccessibilityTreeRead.Walk(
                harness2.Build(), maximumElements: 2000, maximumDepth: 2, includeMenus: false, details: false,
                rows2.Add, (_, _, _) => { });
            check(harness2.FetchedStrategies.SequenceEqual([TreeReadStrategy.ElementAndChildren])
                && depth2.Truncated && harness2.NextSiblingLiveCalls == 0 && harness2.FirstChildLiveCalls == 2
                && rows2.SequenceEqual(["- [1] Button \"R\"", "  - [1/1] Button \"A\"", "  - [1/2] Button \"B\""]),
                "maxDepth=2 uses cached children (zero sibling RPCs) and probes depth-1 first child for truncation");

            var shallowTwoLevel = new FakeNode([1], "R", new FakeNode([1, 1], "A"), new FakeNode([1, 2], "B"));
            var harness2NoTrunc = new FakeAdapter(shallowTwoLevel);
            var rows2NoTrunc = new List<string>();
            var depth2NoTrunc = AccessibilityTreeRead.Walk(
                harness2NoTrunc.Build(), maximumElements: 2000, maximumDepth: 2, includeMenus: false, details: false,
                rows2NoTrunc.Add, (_, _, _) => { });
            check(!depth2NoTrunc.Truncated && rows2NoTrunc.Count == 3,
                "maxDepth=2 on a 2-level tree reports Truncated=false");
        }

        // Fail-safe fallback on transient prefetch failure; no fallback when window vanished or cancelled/timed out.
        {
            var tree = new FakeNode([1], "R",
                new FakeNode([1, 1], "P1", new FakeNode([1, 1, 1], "A")),
                new FakeNode([1, 2], "P2") { Gone = true },
                new FakeNode([1, 3], "P3"));
            var harness = new FakeAdapter(tree) { SubtreeFailure = () => new COMException("transient") };
            var rows = new List<string>();
            var retained = new List<string>();
            var outcome = AccessibilityTreeRead.Walk(
                harness.Build(), maximumElements: 100, maximumDepth: 10, includeMenus: false, details: false,
                rows.Add, (id, _, _) => retained.Add(id));
            check(harness.FetchedStrategies.SequenceEqual([TreeReadStrategy.Subtree, TreeReadStrategy.ElementWalker])
                && outcome.HasUnreadableElements && harness.FirstChildLiveCalls > 0
                && rows.SequenceEqual([
                    "- [1] Button \"R\"",
                    "  - [1/1] Button \"P1\"",
                    "    - [1/1/1] Button \"A\"",
                    "  [One child could not be read.]",
                    "  - [1/3] Button \"P3\"",
                ]) && retained.SequenceEqual(["1", "1/1", "1/1/1", "1/3"]),
                "Transient subtree prefetch failure falls back to element walker and preserves unreadable descendant markers");

            // Vanished window must NOT fall back and must propagate the failure.
            var vanishedHarness = new FakeAdapter(tree)
            {
                WindowCurrent = false,
                SubtreeFailure = () => new ElementNotAvailableException(),
            };
            var propagatedVanished = false;
            try
            {
                AccessibilityTreeRead.Walk(
                    vanishedHarness.Build(), maximumElements: 100, maximumDepth: 10, includeMenus: false, details: false,
                    _ => { }, (_, _, _) => { });
            }
            catch (ElementNotAvailableException) { propagatedVanished = true; }
            check(propagatedVanished && vanishedHarness.FetchedStrategies.SequenceEqual([TreeReadStrategy.Subtree]),
                "Vanished window propagates failure instead of masking it with fallback");

            // Hard guard: OperationCanceledException and AX_TIMEOUT NEVER fall back even if custom predicate returns true.
            foreach (var fatal in new Exception[] { new OperationCanceledException(), new NativeFailure("AX_TIMEOUT", "timed out") })
            {
                var fatalHarness = new FakeAdapter(tree) { SubtreeFailure = () => fatal };
                var caughtSame = false;
                try
                {
                    AccessibilityTreeRead.Walk(
                        fatalHarness.Build(), maximumElements: 100, maximumDepth: 10, includeMenus: false, details: false,
                        _ => { }, (_, _, _) => { }, isPrefetchFallback: _ => true);
                }
                catch (Exception ex) when (ReferenceEquals(ex, fatal)) { caughtSame = true; }
                check(caughtSame && fatalHarness.FetchedStrategies.SequenceEqual([TreeReadStrategy.Subtree]),
                    "Fatal prefetch failure bypasses fallback even with permissive predicate: " + fatal.GetType().Name);
            }

            // ElementAndChildren transient failure also falls back to ElementWalker.
            var simpleTree = new FakeNode([1], "R",
                new FakeNode([1, 1], "P1", new FakeNode([1, 1, 1], "A")),
                new FakeNode([1, 2], "P2"));
            var childFailHarness = new FakeAdapter(simpleTree) { ChildrenFailure = () => new InvalidOperationException("transient") };
            var childFailRows = new List<string>();
            var childFailOutcome = AccessibilityTreeRead.Walk(
                childFailHarness.Build(), maximumElements: 100, maximumDepth: 2, includeMenus: false, details: false,
                childFailRows.Add, (_, _, _) => { });
            check(childFailHarness.FetchedStrategies.SequenceEqual([TreeReadStrategy.ElementAndChildren, TreeReadStrategy.ElementWalker])
                && childFailOutcome.Truncated
                && childFailRows.SequenceEqual(["- [1] Button \"R\"", "  - [1/1] Button \"P1\"", "  - [1/2] Button \"P2\""]),
                "ElementAndChildren transient prefetch failure falls back cleanly to ElementWalker");

            // Node-level missing CachedChildren falls back locally without losing cached siblings.
            var partialTree = new FakeNode([1], "R",
                new FakeNode([1, 1], "P1", new FakeNode([1, 1, 1], "A"), new FakeNode([1, 1, 2], "B")) { CachedChildrenUnavailable = true },
                new FakeNode([1, 2], "P2", new FakeNode([1, 2, 1], "C")));
            var partialHarness = new FakeAdapter(partialTree);
            var partialRows = new List<string>();
            AccessibilityTreeRead.Walk(
                partialHarness.Build(), maximumElements: 100, maximumDepth: 10, includeMenus: false, details: false,
                partialRows.Add, (_, _, _) => { });
            check(partialHarness.FetchedStrategies.SequenceEqual([TreeReadStrategy.Subtree])
                && partialHarness.FirstChildLiveCalls == 3
                && partialRows.SequenceEqual([
                    "- [1] Button \"R\"",
                    "  - [1/1] Button \"P1\"",
                    "    - [1/1/1] Button \"A\"",
                    "    - [1/1/2] Button \"B\"",
                    "  - [1/2] Button \"P2\"",
                    "    - [1/2/1] Button \"C\"",
                ]),
                "Per-node CachedChildren unavailability falls back locally without losing cached siblings");
        }

        // RequireRuntimeId shared helper and true depth-0 RootRuntimeId capture even when the root is collapsed.
        {
            check(AccessibilityTreeRead.RequireRuntimeId([42, -7, 9]) == "42/-7/9",
                "RequireRuntimeId formats valid multi-part including negative RuntimeIds");
            foreach (var missing in new int[]?[] { null, [] })
            {
                try
                {
                    AccessibilityTreeRead.RequireRuntimeId(missing);
                    check(false, "RequireRuntimeId rejects null/empty RuntimeId");
                }
                catch (NativeFailure failure)
                {
                    check(failure.Code == "STALE_SNAPSHOT", "RequireRuntimeId throws STALE_SNAPSHOT on missing RuntimeId");
                }
            }

            // Unnamed Other root is collapsed by AccessibilityText.Retain, so retain() only receives child [99/1];
            // TreeReadOutcome.RootRuntimeId must still report true depth-0 root [99].
            var tree = new FakeNode([99], "",
                new FakeNode([99, 1], "ChildButton")) { ControlType = "Other" };
            var adapter = new FakeAdapter(tree);
            var retained = new List<string>();
            var outcome = AccessibilityTreeRead.Walk(
                adapter.Build(), 2000, 25, false, false, _ => { }, (id, _, _) => retained.Add(id));
            check(retained.SequenceEqual(["99/1"]),
                "Collapsed unnamed Other root skips retain() while keeping its child");
            check(outcome.RootRuntimeId == "99",
                "TreeReadOutcome.RootRuntimeId captures true depth-0 root even when root is collapsed");
        }
    }

    private sealed class FakeNode(int[] id, string name, params FakeNode[] children)
    {
        public int[] Id { get; } = id;
        public string Name { get; } = name;
        public string ControlType { get; init; } = "Button";
        public FakeNode[] Children { get; } = children;
        public FakeNode? Parent { get; set; }
        public bool CachedIdMissing { get; init; }
        public bool CachedChildrenUnavailable { get; init; }
        public bool Gone { get; init; }
    }

    private sealed class FakeAdapter
    {
        private readonly FakeNode root;
        public List<TreeReadStrategy> FetchedStrategies { get; } = [];
        public int FirstChildLiveCalls { get; private set; }
        public int NextSiblingLiveCalls { get; private set; }
        public int ReadLiveRuntimeIdCalls { get; private set; }
        public bool WindowCurrent { get; set; } = true;
        public Func<Exception>? SubtreeFailure { get; set; }
        public Func<Exception>? ChildrenFailure { get; set; }

        public FakeAdapter(FakeNode root)
        {
            this.root = root;
            Link(root);
        }

        private static void Link(FakeNode node)
        {
            foreach (var child in node.Children)
            {
                child.Parent = node;
                Link(child);
            }
        }

        public AccessibilityTreeAdapter<FakeNode> Build() => new(
            FetchRoot: strategy =>
            {
                FetchedStrategies.Add(strategy);
                if (strategy == TreeReadStrategy.Subtree && SubtreeFailure is not null) throw SubtreeFailure();
                if (strategy == TreeReadStrategy.ElementAndChildren && ChildrenFailure is not null) throw ChildrenFailure();
                return root.Gone ? throw new ElementNotAvailableException() : root;
            },
            IsWindowCurrent: () => WindowCurrent,
            TryCachedChildren: (node, out children) =>
            {
                if (node.CachedChildrenUnavailable) { children = null; return false; }
                children = node.Children;
                return true;
            },
            FirstChildLive: node =>
            {
                FirstChildLiveCalls++;
                if (node.Gone) throw new ElementNotAvailableException();
                return node.Children.Length > 0 ? node.Children[0] : null;
            },
            NextSiblingLive: node =>
            {
                NextSiblingLiveCalls++;
                if (node.Parent is not { } parent) return null;
                var index = Array.IndexOf(parent.Children, node);
                return index + 1 < parent.Children.Length ? parent.Children[index + 1] : null;
            },
            TryCachedRuntimeId: node => node.Gone ? throw new ElementNotAvailableException() : (node.CachedIdMissing ? null : node.Id),
            ReadLiveRuntimeId: node => { ReadLiveRuntimeIdCalls++; return node.Gone ? throw new ElementNotAvailableException() : node.Id; },
            ReadNode: node => node.Gone ? throw new ElementNotAvailableException() : new AccessibilityNode { ControlType = node.ControlType, Name = node.Name },
            IsDisappeared: ex => ex is ElementNotAvailableException,
            Check: () => { });
    }
}
