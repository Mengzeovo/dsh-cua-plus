// Bounded read-only verification for UIA text selections without replaying input.
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal readonly record struct SelectionProbeResult(
    int RangeCount,
    int? StartCompare,
    int? EndCompare,
    string? DocumentText,
    int? ActualStart,
    string? ActualText,
    bool Truncated);

internal static class TextSelectionVerify
{
    internal const int PollIntervalMs = 15;
    internal const int MaxWaitMs = 150;

    internal static bool Matches(
        SelectionProbeResult sample,
        TextMatch expected,
        string expectedText,
        string originalDocument,
        bool allowRangeFallback)
    {
        if (sample.RangeCount != 1) return false;
        if (sample.StartCompare == 0 && sample.EndCompare == 0) return true;
        if (!allowRangeFallback) return false;
        if (expected.Length <= 0 || string.IsNullOrEmpty(expectedText) || expected.Length != expectedText.Length) return false;
        if (sample.Truncated) return false;
        if (!string.Equals(sample.DocumentText, originalDocument, StringComparison.Ordinal)) return false;
        if (sample.ActualStart != expected.Start || sample.ActualText is null || sample.ActualText.Length != expected.Length) return false;
        if (!string.Equals(sample.ActualText, expectedText, StringComparison.Ordinal)) return false;
        return expected.Start >= 0
            && expected.Start + expected.Length <= originalDocument.Length
            && string.CompareOrdinal(originalDocument, expected.Start, expectedText, 0, expected.Length) == 0;
    }

    internal static bool DocumentChanged(SelectionProbeResult sample, string originalDocument) =>
        sample.DocumentText is not null
        && !sample.Truncated
        && !string.Equals(sample.DocumentText, originalDocument, StringComparison.Ordinal);

    internal static bool WaitUntilRetained(
        TextMatch expected,
        string expectedText,
        string originalDocument,
        bool allowRangeFallback,
        Func<bool> isWindowCurrent,
        Func<bool, SelectionProbeResult> probe,
        Func<long> clock,
        Action<int> sleep,
        Action check,
        int pollIntervalMs = PollIntervalMs,
        int maxWaitMs = MaxWaitMs)
    {
        check();
        var started = clock();
        while (true)
        {
            check();
            if (!isWindowCurrent()) return false;
            var sample = probe(allowRangeFallback);
            if (Matches(sample, expected, expectedText, originalDocument, allowRangeFallback)) return true;
            if (DocumentChanged(sample, originalDocument)) return false;
            var remaining = maxWaitMs - (clock() - started);
            if (remaining <= 0) return false;
            sleep((int)Math.Min(pollIntervalMs, remaining));
        }
    }
}
