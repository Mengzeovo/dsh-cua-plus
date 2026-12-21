// Pure checks for empty-notice showDiff O(1) fast-path gating, short-circuiting, and UIA root liveness probing.
using System.Runtime.InteropServices;
using System.Windows.Automation;
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;

internal static class DiffFastPathChecks
{
    internal static void Run(Action<bool, string> check)
    {
        // Single source of truth for empty-diff message.
        check(NotificationBatch.EmptyMessage == "No UIA notifications received.",
            "NotificationBatch.EmptyMessage matches the protocol literal");
        check(new NotificationBatch([]).Format(_ => null, _ => false, "- [1] Window", false) == NotificationBatch.EmptyMessage,
            "Empty NotificationBatch formats to EmptyMessage");

        var metrics = new WindowMetrics(900, 1000, 144);
        var validBaseline = new SnapshotBaseline(
            Complete: true, Scope: (nint)100, WindowId: (nint)100, WindowCount: 1,
            Metrics: metrics, RootRuntimeId: "42/7", ScrollGeneration: 3L);
        var validCurrent = new DiffReadState(
            SelectedWindow: (nint)100, Metrics: metrics, ScrollGeneration: 3L, RecentlyScrolled: false);

        // Happy path: all gates + matching scroll generation reuse baseline with one root liveness probe.
        {
            var probes = 0;
            var checks = 0;
            var livenessChecks = 0;
            var decision = DiffFastPath.TryReuseBaseline(
                showDiff: true,
                batch: new NotificationBatch([]),
                previous: validBaseline,
                current: validCurrent,
                isWindowCurrent: () => { livenessChecks++; return true; },
                readRootRuntimeId: () => { probes++; return [42, 7]; },
                check: () => checks++);
            check(decision.UsedFastPath, "Matching baseline and empty notice batch take the fast path");
            check(decision.RootRuntimeId == "42/7", "Fast path preserves the verified root RuntimeId");
            check(livenessChecks == 1, "Fast path verifies window liveness once");
            check(probes == 1, "Fast path runs exactly one lightweight root liveness probe");
            check(checks >= 1, "Fast path respects request cancellation checks before probing");

            // Single-part and negative-part RuntimeIds match properly.
            var single = DiffFastPath.TryReuseBaseline(
                true, new NotificationBatch([]), validBaseline with { RootRuntimeId = "42" }, validCurrent,
                () => true, () => [42], () => { });
            check(single.UsedFastPath && single.RootRuntimeId == "42",
                "Single-part root RuntimeId matches on fast path");

            var negative = DiffFastPath.TryReuseBaseline(
                true, new NotificationBatch([]), validBaseline with { RootRuntimeId = "42/-7/9" }, validCurrent,
                () => true, () => [42, -7, 9], () => { });
            check(negative.UsedFastPath && negative.RootRuntimeId == "42/-7/9",
                "Multi-part negative root RuntimeId matches on fast path");

            var sameAction = DiffFastPath.TryReuseBaseline(
                true, new NotificationBatch([]),
                validBaseline with { ActionGeneration = 5L },
                validCurrent with { ActionGeneration = 5L },
                () => true, () => [42, 7], () => { });
            check(sameAction.UsedFastPath && sameAction.RootRuntimeId == "42/7",
                "Matching ActionGeneration reuses baseline cleanly");
        }

        // Precondition gates: any unmet gate rejects fast path immediately without invoking UIA probe or earlier Win32 liveness check.
        {
            void ExpectBypass(
                string label,
                bool showDiff,
                NotificationBatch? batch,
                SnapshotBaseline? previous,
                DiffReadState current,
                bool isWindowCurrent = true,
                bool expectZeroLivenessCalls = true)
            {
                var probes = 0;
                var livenessCalls = 0;
                var decision = DiffFastPath.TryReuseBaseline(
                    showDiff, batch, previous, current,
                    () => { livenessCalls++; return isWindowCurrent; },
                    () => { probes++; return [42, 7]; },
                    () => { });
                check(!decision.UsedFastPath, $"{label}: bypasses fast path");
                check(decision.RootRuntimeId is null, $"{label}: leaves RootRuntimeId null on bypass");
                check(probes == 0, $"{label}: does not probe UIA root when an earlier gate fails");
                if (expectZeroLivenessCalls)
                    check(livenessCalls == 0, $"{label}: skips Win32 IsCurrent check when earlier gates fail");
            }

            var empty = new NotificationBatch([]);
            ExpectBypass("showDiff=false", false, empty, validBaseline, validCurrent);
            ExpectBypass("batch=null (not comparable)", true, null, validBaseline, validCurrent);
            ExpectBypass("batch.Notices=null (overflow)", true, new NotificationBatch(null), validBaseline, validCurrent);
            ExpectBypass("batch.Notices non-empty with id", true, new NotificationBatch([new UiaNotice("ChildAdded", "42/8")]), validBaseline, validCurrent);
            ExpectBypass("batch.Notices non-empty id-less", true, new NotificationBatch([new UiaNotice("ChildrenInvalidated", null)]), validBaseline, validCurrent);
            ExpectBypass("previous=null", true, empty, null, validCurrent);
            ExpectBypass("previous incomplete", true, empty, validBaseline with { Complete = false }, validCurrent);
            ExpectBypass("previous scope mismatch", true, empty, validBaseline with { Scope = (nint)200 }, validCurrent);
            ExpectBypass("previous window count 0", true, empty, validBaseline with { WindowCount = 0 }, validCurrent);
            ExpectBypass("previous window count 2", true, empty, validBaseline with { WindowCount = 2 }, validCurrent);
            ExpectBypass("previous window id mismatch", true, empty, validBaseline with { WindowId = (nint)200 }, validCurrent);
            ExpectBypass("previous RootRuntimeId null", true, empty, validBaseline with { RootRuntimeId = null }, validCurrent);
            ExpectBypass("previous RootRuntimeId empty", true, empty, validBaseline with { RootRuntimeId = "" }, validCurrent);
            ExpectBypass("width changed", true, empty, validBaseline, validCurrent with { Metrics = metrics with { Width = 901 } });
            ExpectBypass("height changed", true, empty, validBaseline, validCurrent with { Metrics = metrics with { Height = 999 } });
            ExpectBypass("dpi changed", true, empty, validBaseline, validCurrent with { Metrics = metrics with { Dpi = 96 } });
            ExpectBypass("scroll generation changed", true, empty, validBaseline, validCurrent with { ScrollGeneration = 4L });
            ExpectBypass("recently scrolled settling window", true, empty, validBaseline, validCurrent with { RecentlyScrolled = true });
            ExpectBypass("action generation changed", true, empty, validBaseline with { ActionGeneration = 0L }, validCurrent with { ActionGeneration = 1L });
            ExpectBypass("window not current", true, empty, validBaseline, validCurrent, isWindowCurrent: false, expectZeroLivenessCalls: false);
        }

        // FormatWalkedTree returns the live tree on empty-batch bypasses without faking EmptyMessage or TooLarge.
        {
            const string tree = "- [1] Window \"App\"\n  - [1/2] Button \"Done\"";
            const string overflowPrefix = "Diff too large. Showing the current tree instead.\n";
            check(DiffFastPath.FormatWalkedTree(null, _ => null, _ => false, tree, false) == tree,
                "FormatWalkedTree returns full tree when batch is null");
            check(DiffFastPath.FormatWalkedTree(new NotificationBatch([]), _ => null, _ => false, tree, false) == tree,
                "FormatWalkedTree returns full tree directly on empty batch bypass even when complete");
            check(DiffFastPath.FormatWalkedTree(new NotificationBatch([]), _ => null, _ => false, tree, true) == tree,
                "FormatWalkedTree returns full tree directly on empty batch bypass when incomplete");
            check(DiffFastPath.FormatWalkedTree(new NotificationBatch(null), _ => null, _ => false, tree, false) == overflowPrefix + tree,
                "FormatWalkedTree preserves overflow prefix on complete tree");
            check(DiffFastPath.FormatWalkedTree(new NotificationBatch(null), _ => null, _ => false, tree, true) == overflowPrefix + tree,
                "FormatWalkedTree preserves overflow prefix on incomplete tree");
            check(DiffFastPath.FormatWalkedTree(
                new NotificationBatch([new UiaNotice("ChildAdded", "1/2")]),
                id => id == "1/2" ? "[1/2] Button \"Done\"" : null,
                _ => false, tree, false) == "ChildAdded [1/2] Button \"Done\"",
                "FormatWalkedTree preserves compact diff summary for non-empty notices");
            check(DiffFastPath.FormatWalkedTree(
                new NotificationBatch([new UiaNotice("ChildAdded", "1/2")]),
                id => id == "1/2" ? "[1/2] Button \"Done\"" : null,
                _ => false, "x", false) == overflowPrefix + "x",
                "FormatWalkedTree preserves size fallback for oversized non-empty notices");
        }

        // Gate 6: UIA root liveness probe identity check and exception classification.
        {
            DiffReadDecision RunProbe(Func<int[]?> probe, Action? checkAction = null) =>
                DiffFastPath.TryReuseBaseline(
                    true, new NotificationBatch([]), validBaseline, validCurrent,
                    () => true, probe, checkAction ?? (() => { }));

            void ExpectThrows<TException>(string label, Action action, Func<TException, bool>? predicate = null) where TException : Exception
            {
                try
                {
                    action();
                    check(false, $"{label}: expected {typeof(TException).Name}");
                }
                catch (TException error)
                {
                    check(predicate is null || predicate(error), $"{label}: threw expected {typeof(TException).Name}");
                }
            }

            // Root RuntimeId mismatch falls back to full walk cleanly without throwing.
            var changed = RunProbe(() => [42, 99]);
            check(!changed.UsedFastPath && changed.RootRuntimeId is null,
                "Changed UIA root RuntimeId bypasses fast path for full walk");

            // Missing or empty root RuntimeId throws STALE_SNAPSHOT (matching AccessibilityTreeRead.Walk).
            ExpectThrows<NativeFailure>("null root RuntimeId", () => RunProbe(() => null), e => e.Code == "STALE_SNAPSHOT");
            ExpectThrows<NativeFailure>("empty root RuntimeId", () => RunProbe(() => []), e => e.Code == "STALE_SNAPSHOT");

            // Disappeared root propagates directly so caller maps to STALE_SNAPSHOT.
            ExpectThrows<ElementNotAvailableException>("root disappeared",
                () => RunProbe(() => throw new ElementNotAvailableException()));

            // Pre-probe cancellation aborts before calling UIA probe.
            var preCancelProbes = 0;
            ExpectThrows<OperationCanceledException>("pre-probe cancellation",
                () => RunProbe(() => { preCancelProbes++; return [42, 7]; }, checkAction: () => throw new OperationCanceledException()));
            check(preCancelProbes == 0, "Cancelled request does not call UIA root probe");

            // In-probe cancellation and NativeFailures (AX_TIMEOUT or other) propagate directly.
            ExpectThrows<OperationCanceledException>("in-probe cancellation",
                () => RunProbe(() => throw new OperationCanceledException()));
            ExpectThrows<NativeFailure>("in-probe AX_TIMEOUT",
                () => RunProbe(() => throw new NativeFailure("AX_TIMEOUT", "timeout")), e => e.Code == "AX_TIMEOUT");
            ExpectThrows<NativeFailure>("in-probe non-timeout NativeFailure",
                () => RunProbe(() => throw new NativeFailure("WINDOW_CHANGED", "changed")), e => e.Code == "WINDOW_CHANGED");

            // Transient COM failures require a fresh window and cancellation check.
            var checksOnCom = 0;
            var comFallback = RunProbe(() => throw new COMException("busy", unchecked((int)0x8001010A)), checkAction: () => checksOnCom++);
            check(!comFallback.UsedFastPath && comFallback.RootRuntimeId is null,
                "Transient COMException during root probe falls back to full walk");
            check(checksOnCom == 2, "Transient probe fallback re-checks cancellation before returning");
            var liveChecks = 0;
            ExpectThrows<COMException>("Do not start a fallback after losing the probed window",
                () => DiffFastPath.TryReuseBaseline(true, new NotificationBatch([]), validBaseline, validCurrent,
                    () => ++liveChecks == 1, () => throw new COMException("busy", unchecked((int)0x8001010A)), () => { }));

            // Post-catch cancellation propagates instead of returning fallback.
            var postCancelChecks = 0;
            ExpectThrows<OperationCanceledException>("post-COM-catch cancellation propagates",
                () => RunProbe(() => throw new COMException("busy", unchecked((int)0x8001010A)), checkAction: () => { if (++postCancelChecks == 2) throw new OperationCanceledException(); }));

            ExpectThrows<COMException>("COM permission failures must not cause a second observation",
                () => RunProbe(() => throw new COMException("denied", unchecked((int)0x80070005))));
            ExpectThrows<InvalidOperationException>("Unclassified root errors must not cause a second observation",
                () => RunProbe(() => throw new InvalidOperationException("unknown")));

            // Non-transient / fatal exceptions are never swallowed.
            ExpectThrows<UnauthorizedAccessException>("UnauthorizedAccessException propagates",
                () => RunProbe(() => throw new UnauthorizedAccessException()));
            ExpectThrows<OutOfMemoryException>("OutOfMemoryException propagates",
                () => RunProbe(() => throw new OutOfMemoryException()));
        }
    }
}
