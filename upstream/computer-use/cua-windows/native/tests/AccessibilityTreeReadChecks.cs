// Pure checks for accessibility tree prefetch routing, cached traversal, and fail-safe fallback.
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows.Automation;
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;

internal static class AccessibilityTreeReadChecks
{
    private static readonly int[] Depths = [1, 2, 3, 4, 11, 12, 13, 25, 60];
    private static readonly int[] Limits = [1, 31, 32, 33, 34, 63, 64, 65, 127, 128, 129, 256, 511, 512, 513, 2000, 10000];

    internal static void Run(Action<bool, string> check)
    {
        // Exercise the cost boundary on the adapter, not just the formatter.
        CheckSymptom(check);
        CheckBudgetMatrix(check);
        CheckBoundaries(check);
        CheckSizeHintsAndCounts(check);
        Console.WriteLine($"G1 matrix: N={string.Join(",", Limits)} D={string.Join(",", Depths)}");

        // RuntimeId formatting (zero-LINQ single source of truth).
        check(AccessibilityTreeRead.FormatRuntimeId(null) is null, "Null RuntimeId formats to null");
        check(AccessibilityTreeRead.FormatRuntimeId([]) is null, "Empty RuntimeId formats to null");
        check(AccessibilityTreeRead.FormatRuntimeId([42]) == "42", "Single-part RuntimeId formats without separator");
        check(AccessibilityTreeRead.FormatRuntimeId([int.MinValue]) == "-2147483648", "Single-part int.MinValue RuntimeId formats accurately");
        check(AccessibilityTreeRead.FormatRuntimeId([42, 1234, 7]) == "42/1234/7", "Multi-part RuntimeId formats with slashes");
        check(AccessibilityTreeRead.FormatRuntimeId([int.MinValue, 0, -1, int.MaxValue]) == "-2147483648/0/-1/2147483647",
            "Multi-part RuntimeId handles int.MinValue, 0, -1, and int.MaxValue");

        // AccessibilityText.Format fast-quoting equivalence with JsonSerializer.Serialize.
        bool QuoteMatches(string sample)
        {
            var expectedJson = JsonSerializer.Serialize(sample, WireJson.Options);
            var formatted = AccessibilityText.Format(new AccessibilityNode
            {
                ControlType = "Button",
                Name = sample,
                HasValue = true,
                Value = sample,
                Patterns = [sample],
            }, "1/2", details: false);
            return formatted == $"- [1/2] Button {expectedJson} = {expectedJson} patterns=[{expectedJson}]";
        }
        var asciiAllMatch = true;
        for (var ch = 0x20; ch <= 0x7E; ch++)
        {
            if (!QuoteMatches(((char)ch).ToString())) { asciiAllMatch = false; break; }
        }
        check(asciiAllMatch, "AccessibilityText fast-quoting matches JsonSerializer for all ASCII 0x20..0x7E");
        var edgeSamples = new[]
        {
            "条目 123",
            "\u4E00", "\u4E2D", "\u6587", "\u9FA5",
            "\"", "\\", "\n", "\r", "\t", "<", ">", "&", "'",
            "\u0000", "\u007F", "\u0080", "\u9FA6",
            "\uD83D\uDE00",
            "abc\"def\\ghi\n条目\u9FA5\u9FA6",
        };
        check(edgeSamples.All(QuoteMatches), "AccessibilityText fast-quoting matches JsonSerializer for CJK boundaries and escaped characters");
        check(AccessibilityText.Indent(0) == "" && AccessibilityText.Indent(63).Length == 126 && AccessibilityText.Indent(64).Length == 128,
            "AccessibilityText.Indent cache covers 0..63 and falls back cleanly at 64");

        // Production prefetch fallback exception whitelist.
        check(AccessibilityTreeRead.IsPrefetchFallbackException(new ElementNotAvailableException()),
            "ElementNotAvailableException allows fallback when window stays current");
        check(AccessibilityTreeRead.IsPrefetchFallbackException(Busy()),
            "A temporarily busy provider allows a bounded retry");
        check(!AccessibilityTreeRead.IsPrefetchFallbackException(new InvalidOperationException("uncached")),
            "An unclassified failure cannot trigger a second root request");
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
                harness.Build(), maximumElements: 2000, maximumDepth: 25, includeMenus: false, details: false,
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

        // Both walking and prefetch enforce truncation accurately.
        {
            var tree = new FakeNode([1], "R",
                new FakeNode([1, 1], "A",
                    new FakeNode([1, 1, 1], "A1",
                        new FakeNode([1, 1, 1, 1], "A1a"))),
                new FakeNode([1, 2], "B"));
            var harness = new FakeAdapter(tree);
            var rows = new List<string>();
            var byDepth = AccessibilityTreeRead.Walk(
                harness.Build(), maximumElements: 2000, maximumDepth: 3, includeMenus: false, details: false,
                rows.Add, (_, _, _) => { });
            check(harness.FetchedStrategies.SequenceEqual([TreeReadStrategy.ElementWalker])
                && byDepth.Truncated && rows.SequenceEqual([
                    "- [1] Button \"R\"",
                    "  - [1/1] Button \"A\"",
                    "    - [1/1/1] Button \"A1\"",
                    "  - [1/2] Button \"B\"",
                ]), "Live walk marks Truncated=true when depth exceeds maxDepth=3");

            // maxElements truncation inside Subtree mode (using > SmallElementLimit limit on a wider tree).
            var wideChildren = Enumerable.Range(1, 520).Select(i => new FakeNode([1, i], "N" + i)).ToArray();
            var wideTree = new FakeNode([1], "R", wideChildren);
            var wideHarness = new FakeAdapter(wideTree);
            var wideRows = new List<string>();
            var byCount = AccessibilityTreeRead.Walk(
                wideHarness.Build(), maximumElements: 512, maximumDepth: 25, includeMenus: false, details: false,
                wideRows.Add, (_, _, _) => { });
            check(wideHarness.FetchedStrategies.SequenceEqual([TreeReadStrategy.Subtree])
                && byCount.Truncated && wideRows.Count == 512 && wideHarness.FirstChildLiveCalls == 0,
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
            var harness = new FakeAdapter(tree) { SubtreeFailure = () => Busy() };
            var rows = new List<string>();
            var retained = new List<string>();
            var outcome = AccessibilityTreeRead.Walk(
                harness.Build(), maximumElements: 2000, maximumDepth: 25, includeMenus: false, details: false,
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
                    vanishedHarness.Build(), maximumElements: 2000, maximumDepth: 25, includeMenus: false, details: false,
                    _ => { }, (_, _, _) => { });
            }
            catch (ElementNotAvailableException) { propagatedVanished = true; }
            check(propagatedVanished && vanishedHarness.FetchedStrategies.SequenceEqual([TreeReadStrategy.Subtree]),
                "Vanished window propagates failure instead of masking it with fallback");

            // An injected policy can narrow the allowlist but cannot make fatal errors retryable.
            foreach (var fatal in new Exception[]
            {
                new OperationCanceledException(), new NativeFailure("AX_TIMEOUT", "timed out"),
                new NativeFailure("WINDOW_CHANGED", "stale"), new UnauthorizedAccessException(),
                new OutOfMemoryException(), new TimeoutException(), new InvalidOperationException("unknown"),
                new COMException("access denied", unchecked((int)0x80070005)),
                new COMException("out of memory", unchecked((int)0x8007000E)),
                new COMException("UIA timeout", unchecked((int)0x80131505)),
                new COMException("invalid window", unchecked((int)0x80070578)),
                new COMException("unclassified"),
            })
            {
                var fatalHarness = new FakeAdapter(tree) { SubtreeFailure = () => fatal };
                var caughtSame = false;
                try
                {
                    AccessibilityTreeRead.Walk(
                        fatalHarness.Build(), maximumElements: 2000, maximumDepth: 25, includeMenus: false, details: false,
                        _ => { }, (_, _, _) => { }, isPrefetchFallback: _ => true);
                }
                catch (Exception ex) when (ReferenceEquals(ex, fatal)) { caughtSame = true; }
                check(caughtSame && fatalHarness.FetchedStrategies.SequenceEqual([TreeReadStrategy.Subtree]),
                    "Fatal prefetch failure bypasses fallback even with permissive predicate: " + fatal.GetType().Name);
            }

            var pending = new FakeAdapter(tree) { SubtreeFailure = Busy };
            var cancelled = false;
            try
            {
                var adapter = pending.Build() with { Check = () => { if (pending.FetchedStrategies.Count > 0) throw new OperationCanceledException(); } };
                AccessibilityTreeRead.Walk(adapter, 2000, 25, false, false, _ => { }, (_, _, _) => { });
            }
            catch (OperationCanceledException) { cancelled = true; }
            check(cancelled && pending.FetchedStrategies.SequenceEqual([TreeReadStrategy.Subtree]),
                "A cancellation racing a transient error must prevent the live retry");

            // ElementAndChildren transient failure also falls back to ElementWalker.
            var simpleTree = new FakeNode([1], "R",
                new FakeNode([1, 1], "P1", new FakeNode([1, 1, 1], "A")),
                new FakeNode([1, 2], "P2"));
            var childFailHarness = new FakeAdapter(simpleTree) { ChildrenFailure = () => Busy() };
            var childFailRows = new List<string>();
            var childFailOutcome = AccessibilityTreeRead.Walk(
                childFailHarness.Build(), maximumElements: 2000, maximumDepth: 2, includeMenus: false, details: false,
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
                partialHarness.Build(), maximumElements: 2000, maximumDepth: 25, includeMenus: false, details: false,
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

            // Depth-0 root with empty RuntimeId still fails with STALE_SNAPSHOT.
            var emptyRoot = new FakeNode([], "Root") { CachedIdMissing = true };
            var emptyRootStale = false;
            try
            {
                AccessibilityTreeRead.Walk(new FakeAdapter(emptyRoot).Build(), 2000, 25, false, false, _ => { }, (_, _, _) => { });
            }
            catch (NativeFailure failure) { emptyRootStale = failure.Code == "STALE_SNAPSHOT"; }
            check(emptyRootStale, "Depth-0 root with empty live RuntimeId throws STALE_SNAPSHOT");

            // Depth > 0 descendant with missing cached RuntimeId and empty live [] SAFEARRAY is omitted cleanly.
            var phantomTree = new FakeNode([1], "R",
                new FakeNode([1, 1], "A"),
                new FakeNode([], "Phantom", new FakeNode([1, 2, 1], "UnderPhantom")) { CachedIdMissing = true },
                new FakeNode([1, 3], "B"));
            var phantomHarness = new FakeAdapter(phantomTree);
            var phantomRows = new List<string>();
            var phantomRetained = new List<string>();
            var phantomOutcome = AccessibilityTreeRead.Walk(
                phantomHarness.Build(), 2000, 25, false, false, phantomRows.Add, (id, _, _) => phantomRetained.Add(id));
            check(!phantomOutcome.HasUnreadableElements && !phantomOutcome.Truncated
                && phantomOutcome.VisitedCount == 4
                && phantomRetained.SequenceEqual(["1", "1/1", "1/2/1", "1/3"])
                && phantomRows.SequenceEqual([
                    "- [1] Button \"R\"",
                    "  - [1/1] Button \"A\"",
                    "  - [1/2/1] Button \"UnderPhantom\"",
                    "  - [1/3] Button \"B\"",
                ]), "Descendant with empty live RuntimeId is omitted without HasUnreadableElements and excluded from VisitedCount");

            // Depth > 0 descendant whose live ReadLiveRuntimeId throws ElementNotAvailableException still marks unreadable.
            var vanishedRidTree = new FakeNode([1], "R",
                new FakeNode([1, 1], "GoneOnRid") { CachedIdMissing = true, Gone = true },
                new FakeNode([1, 2], "B"));
            var vanishedRidRows = new List<string>();
            var vanishedRidRetained = new List<string>();
            var vanishedRidOutcome = AccessibilityTreeRead.Walk(
                new FakeAdapter(vanishedRidTree).Build(), 2000, 25, false, false,
                vanishedRidRows.Add, (id, _, _) => vanishedRidRetained.Add(id));
            check(vanishedRidOutcome.HasUnreadableElements
                && vanishedRidRetained.SequenceEqual(["1", "1/2"])
                && vanishedRidRows.SequenceEqual([
                    "- [1] Button \"R\"",
                    "  [One child could not be read.]",
                    "  - [1/2] Button \"B\"",
                ]), "Descendant disappearing during live RuntimeId read still emits unreadable marker");
        }
    }

    private static COMException Busy() => new("server busy", unchecked((int)0x8001010A));

    private static void CheckBudgetMatrix(Action<bool, string> check)
    {
        // Wide root and a deeper branch: assert actual requests, disclosure and depth,
        // not just the enum returned by the routing policy.
        var branches = Enumerable.Range(1, 2050).Select(i => new FakeNode([i], "B" + i,
            new FakeNode([i, 2], "C", new FakeNode([i, 3], "D", new FakeNode([i, 4], "E"))))).ToArray();
        var root = new FakeNode([0], "R", branches);
        foreach (var n in Limits)
        foreach (var d in Depths)
        {
            var harness = new FakeAdapter(root);
            var rows = new List<string>();
            var ids = new List<string>();
            var result = AccessibilityTreeRead.Walk(harness.Build(), n, d, false, false, rows.Add,
                (id, _, _) => ids.Add(id));
            var expected = new List<string> { "0" };
            foreach (var branch in branches)
            {
                var node = branch;
                for (var level = 2; level <= d && node != null && expected.Count < n; level++)
                {
                    expected.Add(string.Join("/", node.Id));
                    node = node.Children.FirstOrDefault();
                }
                if (expected.Count == n) break;
            }
            var label = $"N{n} D{d}";
            check(ids.SequenceEqual(expected) && rows.Count == ids.Count && result.RootRuntimeId == "0"
                && result.Truncated == (d < 5 || n < 1 + branches.Length * 4) && !result.HasUnreadableElements,
                label + ": depth-first disclosure, no probe or duplicate IDs retained");
            var route = n <= 128 || d == 1 || (d != 2 && (n < 256 || d <= 12)) ? TreeReadStrategy.ElementWalker
                : d == 2 ? TreeReadStrategy.ElementAndChildren : TreeReadStrategy.Subtree;
            check(harness.FetchedStrategies.SequenceEqual([route]), label + ": fetch must respect both budgets");
            check(harness.FirstChildLiveCalls <= ids.Count && harness.NextSiblingLiveCalls <= ids.Count,
                label + ": never traverse the remainder to detect truncation");
        }
    }

    private static void CheckBoundaries(Action<bool, string> check)
    {
        var cancelled = new FakeAdapter(new FakeNode([1], "root"));
        try
        {
            var adapter = cancelled.Build() with { Check = () => throw new OperationCanceledException() };
            AccessibilityTreeRead.Walk(adapter, 2000, 25, false, false, _ => { }, (_, _, _) => { });
            check(false, "A pre-cancelled observation must fail");
        }
        catch (OperationCanceledException)
        {
            check(cancelled.FetchedStrategies.Count == 0, "Cancellation must precede any root prefetch");
        }

        var deep = new FakeNode([61], "end");
        for (var i = 60; i > 0; i--) deep = new FakeNode([i], "level", deep);
        foreach (var d in Depths)
        {
            var rows = new List<string>();
            var result = AccessibilityTreeRead.Walk(new FakeAdapter(deep).Build(), 10000, d, false, false,
                rows.Add, (_, _, _) => { });
            check(rows.Count == d && result.Truncated && rows.Last().StartsWith(AccessibilityText.Indent(d - 1) + $"- [{d}] "),
                $"D{d}: root is level one, one deeper element requires a truncation marker");
        }
        var menu = new FakeNode([2], "menu", new FakeNode([3], "item")) { ControlType = "Menu" };
        var root = new FakeNode([1], "root", menu, new FakeNode([2], "duplicate"),
            new FakeNode([4], "gone") { Gone = true }, new FakeNode([5], "last"));
        foreach (var open in new[] { false, true })
        foreach (var details in new[] { false, true })
        {
            var rows = new List<string>();
            var ids = new List<string>();
            var adapter = new FakeAdapter(root).Build();
            adapter = adapter with { ReadNode = e => new AccessibilityNode { Name = e.Name, ControlType = e.ControlType, Bounds = (1, 2, 3, 4) } };
            var result = AccessibilityTreeRead.Walk(adapter, 33, 3, open, details, rows.Add, (id, _, _) => ids.Add(id));
            check(!result.Truncated && result.HasUnreadableElements && ids.SequenceEqual(open ? ["1", "2", "3", "5"] : new[] { "1", "2", "5" })
                && rows[2].StartsWith(open ? "    - [3] Button" : "    [menu contents omitted;")
                && rows[3] == "  [One child could not be read.]" && rows.Last().Contains("bounds=[1,2,3,4]") == details,
                "N33 D3: preserve menu, detail, duplicate and unreadable semantics");
        }
        foreach (var failure in new Exception[] { new OperationCanceledException(), new NativeFailure("NATIVE_RESPONSE_LIMIT", "limit") })
        {
            var interrupted = new FakeAdapter(root);
            var rows = 0;
            var caught = false;
            try
            {
                AccessibilityTreeRead.Walk(interrupted.Build(), 33, 25, false, false,
                    _ => { if (++rows == 2) throw failure; }, (_, _, _) => { });
            }
            catch (Exception ex) when (ReferenceEquals(ex, failure)) { caught = true; }
            check(caught && rows == 2 && interrupted.FetchedStrategies.SequenceEqual([TreeReadStrategy.ElementWalker]),
                "A failed output cannot continue walking or trigger another fetch");
        }
    }

    private static void CheckSizeHintsAndCounts(Action<bool, string> check)
    {
        // New BulkMinimum=256 cutoff: N=255 stays ElementWalker; N=256/257 use Subtree at D>=13 and ElementWalker at D<=12.
        check(AccessibilityTreeRead.BulkMinimum == 256, "BulkMinimum cutoff is updated to 256");
        check(AccessibilityTreeRead.SelectStrategy(255, 25) == TreeReadStrategy.ElementWalker, "N=255 D=25 stays ElementWalker");
        check(AccessibilityTreeRead.SelectStrategy(256, 13) == TreeReadStrategy.Subtree, "N=256 D=13 uses Subtree");
        check(AccessibilityTreeRead.SelectStrategy(257, 25) == TreeReadStrategy.Subtree, "N=257 D=25 uses Subtree");
        check(AccessibilityTreeRead.SelectStrategy(256, 12) == TreeReadStrategy.ElementWalker, "N=256 D=12 stays ElementWalker");
        check(AccessibilityTreeRead.SelectStrategy(257, 12) == TreeReadStrategy.ElementWalker, "N=257 D=12 stays ElementWalker");

        // VisitedCount and MaxDepth exclude disappeared nodes and include collapsed unnamed containers.
        var nested = new FakeNode([1], "",
            new FakeNode([1, 1], "Child",
                new FakeNode([1, 1, 1], "GrandChild")),
            new FakeNode([1, 2], "Gone") { Gone = true }) { ControlType = "Other" };
        var countHarness = new FakeAdapter(nested);
        var countOutcome = AccessibilityTreeRead.Walk(
            countHarness.Build(), 2000, 25, false, false, _ => { }, (_, _, _) => { });
        check(countOutcome.VisitedCount == 3 && countOutcome.MaxDepth == 3 && countOutcome.HasUnreadableElements,
            "VisitedCount=3 and MaxDepth=3 count collapsed root and readable descendants while excluding disappeared node");

        var chain = new FakeNode([10], "Leaf");
        for (var i = 9; i >= 1; i--) chain = new FakeNode([i], "L" + i, chain);
        var chainOutcome = AccessibilityTreeRead.Walk(
            new FakeAdapter(chain).Build(), 2000, 25, false, false, _ => { }, (_, _, _) => { });
        check(chainOutcome.VisitedCount == 10 && chainOutcome.MaxDepth == 10,
            "Deep chain reports exact 1-indexed VisitedCount=10 and MaxDepth=10");

        // ObservedTreeHint.Match validation rules.
        var metrics = new WindowMetrics(800, 600, 96);
        var hint = new ObservedTreeHint(
            VisitedCount: 16, MaxDepth: 5, Metrics: metrics, RootRuntimeId: "42/1",
            ScrollGeneration: 2, ActionGeneration: 3, IncludeMenus: false);
        check(hint.Match(metrics, 2, 3, false, "42/1") == new ObservedTreeSize(16, 5),
            "Matching hint returns observed size");
        check(hint.Match(metrics, 2, 3, false, null) == new ObservedTreeSize(16, 5),
            "Matching hint accepts absent expected root id");
        check(hint.Match(metrics with { Width = 801 }, 2, 3, false, "42/1") is null, "Hint invalidates on width change");
        check(hint.Match(metrics with { Height = 601 }, 2, 3, false, "42/1") is null, "Hint invalidates on height change");
        check(hint.Match(metrics with { Dpi = 120 }, 2, 3, false, "42/1") is null, "Hint invalidates on DPI change");
        check(hint.Match(metrics, 3, 3, false, "42/1") is null, "Hint invalidates on scroll generation change");
        check(hint.Match(metrics, 2, 4, false, "42/1") is null, "Hint invalidates on action generation change");
        check(hint.Match(metrics, 2, 3, false, "42/2") is null, "Hint invalidates on root RuntimeId change");
        check(hint.Match(metrics, 2, 3, true, "42/1") is null, "Hint invalidates when includeMenus widens false->true");

        var menuHint = hint with { IncludeMenus = true };
        check(menuHint.Match(metrics, 2, 3, false, "42/1") == new ObservedTreeSize(16, 5),
            "Hint stays valid when includeMenus narrows true->false");

        // ApplySizeHint & Walk(..., sizeHint): promotion bounds and hard narrow invariants.
        var smallHint = new ObservedTreeSize(16, 5);
        check(AccessibilityTreeRead.ApplySizeHint(TreeReadStrategy.ElementWalker, 34, 5, smallHint) == TreeReadStrategy.Subtree,
            "Small complete hint promotes N=34 D=5 to Subtree");
        check(AccessibilityTreeRead.ApplySizeHint(TreeReadStrategy.ElementWalker, 255, 25, smallHint) == TreeReadStrategy.Subtree,
            "Small complete hint promotes N=255 D=25 to Subtree");
        check(AccessibilityTreeRead.ApplySizeHint(TreeReadStrategy.ElementWalker, 33, 25, smallHint) == TreeReadStrategy.ElementWalker,
            "Small hint never promotes N<=33");
        check(AccessibilityTreeRead.ApplySizeHint(TreeReadStrategy.ElementWalker, 255, 3, smallHint) == TreeReadStrategy.ElementWalker,
            "Small hint never promotes D<=3");
        check(AccessibilityTreeRead.ApplySizeHint(TreeReadStrategy.ElementAndChildren, 255, 2, smallHint) == TreeReadStrategy.ElementAndChildren,
            "Small hint preserves ElementAndChildren at D=2");

        var deepSmallHint = new ObservedTreeSize(225, 14);
        check(AccessibilityTreeRead.ApplySizeHint(TreeReadStrategy.ElementWalker, 2000, 4, deepSmallHint) == TreeReadStrategy.ElementWalker,
            "Shallow D=4 below observed MaxDepth=14 stays ElementWalker");
        check(AccessibilityTreeRead.ApplySizeHint(TreeReadStrategy.ElementWalker, 255, 14, deepSmallHint) == TreeReadStrategy.Subtree,
            "Depth reaching observed MaxDepth=14 promotes small tree to Subtree");

        var largeHint = new ObservedTreeSize(2025, 15);
        check(AccessibilityTreeRead.ApplySizeHint(TreeReadStrategy.ElementWalker, 128, 25, largeHint) == TreeReadStrategy.ElementWalker,
            "Large tree hint never promotes ElementWalker to Subtree");
        check(AccessibilityTreeRead.ApplySizeHint(TreeReadStrategy.ElementWalker, 255, 25, new ObservedTreeSize(257, 10)) == TreeReadStrategy.ElementWalker,
            "Hint above SmallTreeHintLimit never promotes ElementWalker");

        // End-to-end Walk() honors sizeHint while preserving N<=33 and D<=3 guardrails.
        var promotedHarness = new FakeAdapter(chain);
        var promotedOutcome = AccessibilityTreeRead.Walk(
            promotedHarness.Build(), 128, 12, false, false, _ => { }, (_, _, _) => { },
            sizeHint: new ObservedTreeSize(10, 10));
        check(promotedHarness.FetchedStrategies.SequenceEqual([TreeReadStrategy.Subtree])
            && promotedOutcome.VisitedCount == 10 && promotedOutcome.MaxDepth == 10,
            "Walk promotes N=128 D=12 to Subtree when complete small hint matches");

        var guardedN33 = new FakeAdapter(chain);
        AccessibilityTreeRead.Walk(
            guardedN33.Build(), 33, 25, false, false, _ => { }, (_, _, _) => { },
            sizeHint: new ObservedTreeSize(10, 10));
        check(guardedN33.FetchedStrategies.SequenceEqual([TreeReadStrategy.ElementWalker]),
            "Walk ignores sizeHint for N=33");

        var guardedD3 = new FakeAdapter(chain);
        AccessibilityTreeRead.Walk(
            guardedD3.Build(), 255, 3, false, false, _ => { }, (_, _, _) => { },
            sizeHint: new ObservedTreeSize(10, 10));
        check(guardedD3.FetchedStrategies.SequenceEqual([TreeReadStrategy.ElementWalker]),
            "Walk ignores sizeHint for D=3");
    }

    private static void CheckSymptom(Action<bool, string> check)
    {
        var tree = new FakeNode([1], "root", new FakeNode([2], "group", new FakeNode([3], "list",
            Enumerable.Range(4, 6000).Select(i => new FakeNode([i], "row")).ToArray())));
        foreach (var (n, d) in new[] { (33, 25), (2000, 3) })
        {
            var adapter = new FakeAdapter(tree);
            var retained = new List<string>();
            var read = AccessibilityTreeRead.Walk(adapter.Build(), n, d, false, false, _ => { },
                (id, _, _) => retained.Add(id));
            check(read.Truncated && retained.Count == (n == 33 ? 33 : 3)
                && adapter.FetchedStrategies.SequenceEqual([TreeReadStrategy.ElementWalker]),
                $"N{n} D{d}: never fetch the 6000 undisclosed rows just to truncate");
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
