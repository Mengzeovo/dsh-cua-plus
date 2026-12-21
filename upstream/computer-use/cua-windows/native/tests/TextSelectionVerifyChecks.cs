// Pure checks for bounded read-only UIA text selection verification.
using System.Windows.Automation;
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;

internal static class TextSelectionVerifyChecks
{
    internal static void Run(Action<bool, string> check)
    {
        var expected = new TextMatch(3, 5);

        // Primary fast-path: exact endpoint comparison passes immediately without fallback metadata or sleeps.
        {
            var sleeps = 0;
            var probes = 0;
            var ok = TextSelectionVerify.WaitUntilRetained(
                expected, "alpha", "go-alpha", allowRangeFallback: false,
                isWindowCurrent: () => true,
                probe: _ => { probes++; return new(1, 0, 0, null, null, null, false); },
                clock: () => 0,
                sleep: _ => sleeps++,
                check: () => { });
            check(ok && probes == 1 && sleeps == 0,
                "Primary endpoint match (0,0) passes immediately with zero sleeps and no fallback fields");
        }

        // End-of-text Chromium quirk: CompareEndpoints(End) returns 1, while doc/offset/text all match.
        {
            var sleeps = 0;
            var probes = 0;
            var ok = TextSelectionVerify.WaitUntilRetained(
                expected, "alpha", "go-alpha", allowRangeFallback: true,
                isWindowCurrent: () => true,
                probe: readDetails =>
                {
                    probes++;
                    check(readDetails, "Range fallback requests detailed read-back when enabled");
                    return new(1, 0, 1, "go-alpha", 3, "alpha", false);
                },
                clock: () => 0,
                sleep: _ => sleeps++,
                check: () => { });
            check(ok && probes == 1 && sleeps == 0,
                "End-of-text Chromium range mismatch passes immediately when doc, offset, length and text all match");
        }

        // Interior delayed settling: stale caret at attempt 0, exact endpoint match after 15ms sleep.
        {
            long now = 0;
            var sleeps = new List<int>();
            var interior = new TextMatch(1, 5);
            SelectionProbeResult[] samples =
            [
                new(1, 1, null, "go-alpha", 8, "", false),
                new(1, 0, 0, null, null, null, false),
            ];
            var idx = 0;
            var ok = TextSelectionVerify.WaitUntilRetained(
                interior, "o-alp", "go-alpha", allowRangeFallback: true,
                isWindowCurrent: () => true,
                probe: _ => samples[Math.Min(idx++, samples.Length - 1)],
                clock: () => now,
                sleep: ms => { sleeps.Add(ms); now += ms; },
                check: () => { });
            check(ok && idx == 2 && sleeps.SequenceEqual([TextSelectionVerify.PollIntervalMs]),
                "Interior selection settles cleanly after one bounded sleep");
        }

        // Duplicate text negative case: must never match text alone when start offset differs.
        {
            const string dupDoc = "alpha beta alpha";
            var secondAlpha = new TextMatch(11, 5);
            var wrongOffset = new SelectionProbeResult(1, 0, 1, dupDoc, 0, "alpha", false);
            check(!TextSelectionVerify.Matches(wrongOffset, secondAlpha, "alpha", dupDoc, allowRangeFallback: true),
                "Duplicate text at wrong offset is rejected");
            check(TextSelectionVerify.Matches(wrongOffset with { ActualStart = 11 }, secondAlpha, "alpha", dupDoc, allowRangeFallback: true),
                "Duplicate text at exact requested offset is accepted");
        }

        // Wrong length / collapsed caret negative cases.
        {
            check(!TextSelectionVerify.Matches(new(1, 0, 1, "go-alpha", 3, "", false), expected, "alpha", "go-alpha", true),
                "Collapsed caret is rejected");
            check(!TextSelectionVerify.Matches(new(1, 0, 1, "go-alpha", 3, "alp", false), expected, "alpha", "go-alpha", true),
                "Short selection text is rejected");
            check(!TextSelectionVerify.Matches(new(1, 0, 1, "go-alpha", 3, "alphX", false), expected, "alpha", "go-alpha", true),
                "Mismatched selection text of same length is rejected");
        }

        // Document changed aborts immediately on attempt 0 without waiting.
        {
            long now = 0;
            var sleeps = 0;
            var probes = 0;
            var ok = TextSelectionVerify.WaitUntilRetained(
                expected, "alpha", "go-alpha", allowRangeFallback: true,
                isWindowCurrent: () => true,
                probe: _ => { probes++; return new(1, 0, 1, "no-alpha", 3, "alpha", false); },
                clock: () => now,
                sleep: ms => { sleeps++; now += ms; },
                check: () => { });
            check(!ok && probes == 1 && sleeps == 0,
                "Changed document aborts verification immediately with zero sleeps");
        }

        // Password and cursor guards disable range fallback while still allowing exact endpoint match.
        {
            var rangeMatch = new SelectionProbeResult(1, 0, 1, "go-alpha", 3, "alpha", false);
            check(!TextSelectionVerify.Matches(rangeMatch, expected, "alpha", "go-alpha", allowRangeFallback: false),
                "Disabled range fallback (password or cursor mode) rejects endpoint mismatch even with matching text/offset");
            check(TextSelectionVerify.Matches(new(1, 0, 0, null, null, null, false), expected, "alpha", "go-alpha", allowRangeFallback: false),
                "Disabled range fallback still accepts exact (0,0) endpoint match");

            long now = 0;
            var sleeps = 0;
            var idx = 0;
            var ok = TextSelectionVerify.WaitUntilRetained(
                expected, "alpha", "go-alpha", allowRangeFallback: false,
                isWindowCurrent: () => true,
                probe: readDetails =>
                {
                    check(!readDetails, "Disabled range fallback never requests detailed text read-back");
                    return idx++ == 0
                        ? new(1, 1, null, null, null, null, false)
                        : new(1, 0, 0, null, null, null, false);
                },
                clock: () => now,
                sleep: ms => { sleeps++; now += ms; },
                check: () => { });
            check(ok && idx == 2 && sleeps == 1,
                "Cursor/password mode still permits bounded read-only settling to exact (0,0)");
        }

        // Multi-range, zero-range, and truncated read-back are rejected.
        {
            check(!TextSelectionVerify.Matches(new(0, 0, 0, "go-alpha", 3, "alpha", false), expected, "alpha", "go-alpha", true),
                "Zero ranges are rejected");
            check(!TextSelectionVerify.Matches(new(2, 0, 0, "go-alpha", 3, "alpha", false), expected, "alpha", "go-alpha", true),
                "Multiple ranges are rejected");
            check(!TextSelectionVerify.Matches(new(1, 0, 1, "go-alpha", 3, "alpha", true), expected, "alpha", "go-alpha", true),
                "Truncated range read-back is rejected");
        }

        // Vanished window stops immediately without probing or sleeping.
        {
            var probes = 0;
            var sleeps = 0;
            var ok = TextSelectionVerify.WaitUntilRetained(
                expected, "alpha", "go-alpha", allowRangeFallback: true,
                isWindowCurrent: () => false,
                probe: _ => { probes++; return new(1, 0, 0, null, null, null, false); },
                clock: () => 0,
                sleep: _ => sleeps++,
                check: () => { });
            check(!ok && probes == 0 && sleeps == 0,
                "Vanished window exits immediately with zero probes and zero sleeps");
        }

        // Cancellation and fatal exceptions propagate immediately without swallowing or retrying.
        foreach (var ex in new Exception[]
        {
            new OperationCanceledException(),
            new ElementNotAvailableException(),
            new NativeFailure("AX_TIMEOUT", "timeout"),
        })
        {
            var probes = 0;
            var caught = false;
            try
            {
                TextSelectionVerify.WaitUntilRetained(
                    expected, "alpha", "go-alpha", allowRangeFallback: true,
                    isWindowCurrent: () => true,
                    probe: _ => { probes++; throw ex; },
                    clock: () => 0,
                    sleep: _ => { },
                    check: () => { });
            }
            catch (Exception error) when (ReferenceEquals(error, ex)) { caught = true; }
            check(caught && probes == 1, $"Exception {ex.GetType().Name} propagates without retry");
        }

        {
            var checksRun = 0;
            var cancelled = false;
            try
            {
                TextSelectionVerify.WaitUntilRetained(
                    expected, "alpha", "go-alpha", allowRangeFallback: true,
                    isWindowCurrent: () => true,
                    probe: _ => new(1, 1, null, "go-alpha", 8, "", false),
                    clock: () => 0,
                    sleep: _ => { },
                    check: () => { if (++checksRun == 2) throw new OperationCanceledException(); });
            }
            catch (OperationCanceledException) { cancelled = true; }
            check(cancelled, "Cancellation check propagates immediately before first probe");
        }

        // Permanent mismatch exits cleanly at maxWaitMs (150 ms) without hanging.
        {
            long now = 0;
            var sleeps = new List<int>();
            var ok = TextSelectionVerify.WaitUntilRetained(
                expected, "alpha", "go-alpha", allowRangeFallback: true,
                isWindowCurrent: () => true,
                probe: _ => new(1, 1, null, "go-alpha", 8, "", false),
                clock: () => now,
                sleep: ms => { sleeps.Add(ms); now += ms; },
                check: () => { });
            check(!ok && now == TextSelectionVerify.MaxWaitMs && sleeps.Sum() == TextSelectionVerify.MaxWaitMs,
                "Permanent mismatch terminates cleanly at MaxWaitMs (150 ms)");
        }
    }
}
