// Checks for scroll-settling stability waits and background keyboard focus/post hardening.
using System.Windows;
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;

internal static class ScrollAndInputChecks
{
    internal static void Run(Action<bool, string> check, Action<Action, string> refuses)
    {
        var window = new Win32.Rect { Left = 100, Top = 200, Right = 1000, Bottom = 1200 }; // 900x1000

        // Action classification.
        check(ScrollSettling.IsScrollIntoViewAction("ScrollItem.ScrollIntoView"), "ScrollItem.ScrollIntoView is identified");
        check(!ScrollSettling.IsScrollIntoViewAction("Scroll.ScrollVertical"), "Scroll.ScrollVertical is not ScrollIntoView");
        foreach (var action in new[] { "ScrollItem.ScrollIntoView", "Scroll.Scroll", "Scroll.ScrollHorizontal", "Scroll.ScrollVertical", "Scroll.SetScrollPercent" })
            check(ScrollSettling.IsScrollAction(action), "Scroll action marks window scrolled: " + action);
        foreach (var action in new[] { "Invoke.Invoke", "Value.SetValue", "Toggle.Toggle" })
            check(!ScrollSettling.IsScrollAction(action), "Non-scroll action does not mark window scrolled: " + action);

        // Bounds conversion & window-center coordinate parity with WindowState.Point.
        check(ElementBounds.FromRect(Rect.Empty) is null, "Empty UIA rect maps to null bounds");
        check(ElementBounds.FromRect(new Rect(110, 220, 80, 20)) == new ElementBounds(110, 220, 80, 20), "Valid UIA rect maps to ElementBounds");
        check(ScrollSettling.IsCenterInWindow(new ElementBounds(90, 190, 20, 20), window), "Center at relative (0, 0) lies inside window");
        check(ScrollSettling.IsCenterInWindow(new ElementBounds(989, 1189, 20, 20), window), "Center at relative (899, 999) lies inside window");
        check(!ScrollSettling.IsCenterInWindow(new ElementBounds(990, 250, 20, 20), window), "Center at relative x == width lies outside window");
        check(!ScrollSettling.IsCenterInWindow(new ElementBounds(200, 1190, 20, 20), window), "Center at relative y == height lies outside window");
        check(!ScrollSettling.IsCenterInWindow(new ElementBounds(89, 250, 20, 20), window), "Center at relative x < 0 lies outside window");
        check(!ScrollSettling.IsCenterInWindow(new ElementBounds(200, 189, 20, 20), window), "Center at relative y < 0 lies outside window");
        check(!ScrollSettling.IsCenterInWindow(new ElementBounds(double.NaN, 250, 20, 20), window), "NaN bounds lie outside window");
        check(!ScrollSettling.IsCenterInWindow(new ElementBounds(200, 250, 20, 20), new Win32.Rect { Left = 0, Top = 0, Right = 0, Bottom = 100 }),
            "Degenerate window rect rejects any bounds");

        // Bounds closeness tolerance (<= 1px on all four edges).
        var steady = new ElementBounds(150, 400, 200, 30);
        check(ScrollSettling.AreBoundsClose(steady, new ElementBounds(150.5, 400.8, 199.6, 30.2)), "Sub-pixel jitter within 1px counts as stable");
        check(!ScrollSettling.AreBoundsClose(steady, new ElementBounds(150, 401.5, 200, 30)), "Vertical shift > 1px counts as moving");
        check(!ScrollSettling.AreBoundsClose(steady, new ElementBounds(150, 400, 202, 30)), "Width change > 1px counts as unstable");
        check(!ScrollSettling.AreBoundsClose(steady, new ElementBounds(double.PositiveInfinity, 400, 200, 30)), "Non-finite bounds are never close");

        // Recent scroll window checks.
        check(!ScrollSettling.IsRecentlyScrolled(null, 1000), "Unscrolled window is not recently scrolled");
        check(ScrollSettling.IsRecentlyScrolled(1000, 1000), "Zero elapsed ms is within recent scroll window");
        check(ScrollSettling.IsRecentlyScrolled(1000, 1499), "499ms elapsed is within 500ms recent scroll window");
        check(!ScrollSettling.IsRecentlyScrolled(1000, 1500), "Exact 500ms boundary expires recent scroll window");
        check(!ScrollSettling.IsRecentlyScrolled(1500, 1000), "Negative delta is ignored");

        // WaitAfterScrollIntoView: fast path when already inside window and unmoved.
        {
            var sleeps = 0;
            var samples = 0;
            var before = new ElementBounds(200, 350, 180, 24);
            var result = ScrollSettling.WaitAfterScrollIntoView(
                before, window,
                () => { samples++; return (new ElementBounds(200, 350.5, 180, 24), window); },
                () => 0,
                _ => sleeps++,
                () => { });
            check(result is not null && sleeps == 0 && samples == 1,
                "ScrollIntoView fast-paths with zero sleep when element starts inside window and stays put");
        }

        // WaitAfterScrollIntoView: off-screen -> enters window -> smooth-scrolls -> settles on two matching frames.
        {
            long now = 0;
            var sleeps = new List<int>();
            ElementBounds?[] frames =
            [
                new ElementBounds(200, 1450, 180, 24), // still off-screen right after ScrollIntoView
                new ElementBounds(200, 1300, 180, 24), // still off-screen
                new ElementBounds(200, 900, 180, 24),  // enters window, still moving
                new ElementBounds(200, 680, 180, 24),  // moving (smooth scroll)
                new ElementBounds(200, 680, 180, 24),  // stable second frame!
                new ElementBounds(200, 500, 180, 24),  // must not be read
            ];
            var idx = 0;
            var settled = ScrollSettling.WaitAfterScrollIntoView(
                new ElementBounds(200, 1450, 180, 24), window,
                () => (frames[Math.Min(idx++, frames.Length - 1)], window),
                () => now,
                ms => { sleeps.Add(ms); now += ms; },
                () => { },
                pollIntervalMs: 25, maxWaitMs: 450);
            check(settled == new ElementBounds(200, 680, 180, 24) && idx == 5 && sleeps.Count == 4,
                "ScrollIntoView waits through off-screen and mid-animation frames until two consecutive in-window frames match");
        }

        // WaitAfterScrollIntoView: element initially in-window but moved right away still waits for second matching frame.
        {
            long now = 0;
            var sleeps = 0;
            ElementBounds?[] frames =
            [
                new ElementBounds(200, 669, 180, 24), // jumped immediately from 1138 to 669
                new ElementBounds(200, 669, 180, 24), // confirmed stationary
            ];
            var idx = 0;
            var settled = ScrollSettling.WaitAfterScrollIntoView(
                new ElementBounds(200, 1138, 180, 24), window,
                () => (frames[Math.Min(idx++, frames.Length - 1)], window),
                () => now,
                ms => { sleeps++; now += ms; },
                () => { },
                pollIntervalMs: 25, maxWaitMs: 450);
            check(settled == new ElementBounds(200, 669, 180, 24) && sleeps == 1 && idx == 2,
                "ScrollIntoView waits for confirmation frame when in-window element shifts position");
        }

        // WaitAfterScrollIntoView: permanently off-screen element exits cleanly at timeout without hanging.
        {
            long now = 0;
            var sleeps = new List<int>();
            var offscreen = new ElementBounds(200, 1800, 180, 24);
            var settled = ScrollSettling.WaitAfterScrollIntoView(
                offscreen, window,
                () => (offscreen, window),
                () => now,
                ms => { sleeps.Add(ms); now += ms; },
                () => { },
                pollIntervalMs: 25, maxWaitMs: 100);
            check(settled == offscreen && now == 100 && sleeps.SequenceEqual([25, 25, 25, 25]),
                "ScrollIntoView exits cleanly at maxWaitMs without hanging when element remains off-screen");
        }

        // WaitAfterScrollIntoView: cancellation propagates immediately.
        {
            long now = 0;
            var checksRun = 0;
            var cancelled = false;
            try
            {
                ScrollSettling.WaitAfterScrollIntoView(
                    new ElementBounds(200, 1800, 180, 24), window,
                    () => (new ElementBounds(200, 1800, 180, 24), window),
                    () => now,
                    ms => now += ms,
                    () => { if (++checksRun == 3) throw new OperationCanceledException(); },
                    pollIntervalMs: 25, maxWaitMs: 450);
            }
            catch (OperationCanceledException) { cancelled = true; }
            check(cancelled && now <= 25, "ScrollIntoView propagates cancellation immediately");
        }

        // WaitForStablePointerBounds: ordinary click (!recentlyScrolled, in-window) has zero extra wait or reads.
        {
            var sleeps = 0;
            var extraReads = 0;
            var first = new PointerBoundsSample<int>(new ElementBounds(200, 400, 180, 24), window, 1);
            var result = ScrollSettling.WaitForStablePointerBounds(
                first, recentlyScrolled: false,
                () => { extraReads++; return first; },
                () => 0, _ => sleeps++, () => { });
            check(result == first && sleeps == 0 && extraReads == 0,
                "Ordinary in-window click without recent scroll does zero waits and zero extra reads");
        }

        // WaitForStablePointerBounds: empty bounds without recent scroll fails fast (no wait).
        {
            var sleeps = 0;
            var first = new PointerBoundsSample<int>(null, window, 1);
            var result = ScrollSettling.WaitForStablePointerBounds(
                first, recentlyScrolled: false,
                () => first, () => 0, _ => sleeps++, () => { });
            check(result.Bounds is null && sleeps == 0,
                "Empty bounds without recent scroll returns immediately without waiting");
        }

        // WaitForStablePointerBounds: recently scrolled + stale edge-clipped field-21 jumps on poll 1 and settles on poll 2.
        {
            long now = 0;
            var sleeps = 0;
            var stale = new ElementBounds(200, 1138, 180, 24);  // center y=1150, still inside [200, 1200)
            var scrolled = new ElementBounds(200, 669, 180, 24);
            var first = new PointerBoundsSample<int>(stale, window, 1);
            PointerBoundsSample<int>[] polls = [new(scrolled, window, 2), new(scrolled, window, 3)];
            var idx = 0;
            var result = ScrollSettling.WaitForStablePointerBounds(
                first, recentlyScrolled: true,
                () => polls[Math.Min(idx++, polls.Length - 1)],
                () => now, ms => { sleeps++; now += ms; }, () => { },
                pollIntervalMs: 25, maxWaitMs: 500);
            check(result.Bounds == scrolled && result.Geometry == 3 && sleeps == 2 && idx == 2,
                "Recently scrolled click catches delayed UIA bounds jump on in-window element and waits for steady frame");
        }

        // WaitForStablePointerBounds: off-screen element without recent scroll waits and succeeds if it enters window.
        {
            long now = 0;
            var sleeps = 0;
            var offscreen = new ElementBounds(200, 1450, 180, 24);
            var visible = new ElementBounds(200, 600, 180, 24);
            var first = new PointerBoundsSample<int>(offscreen, window, 1);
            PointerBoundsSample<int>[] polls = [new(visible, window, 2), new(visible, window, 3)];
            var idx = 0;
            var result = ScrollSettling.WaitForStablePointerBounds(
                first, recentlyScrolled: false,
                () => polls[Math.Min(idx++, polls.Length - 1)],
                () => now, ms => { sleeps++; now += ms; }, () => { },
                pollIntervalMs: 25, maxWaitMs: 500);
            check(result.Bounds == visible && sleeps == 2,
                "Out-of-window initial click bounds trigger settle wait and use settled coordinates");
        }

        // WaitForStablePointerBounds: permanently off-screen element times out cleanly so caller rejects INVALID_ARGUMENT.
        {
            long now = 0;
            var sleeps = 0;
            var offscreen = new ElementBounds(200, 1450, 180, 24);
            var first = new PointerBoundsSample<int>(offscreen, window, 1);
            var result = ScrollSettling.WaitForStablePointerBounds(
                first, recentlyScrolled: false,
                () => first, () => now, ms => { sleeps++; now += ms; }, () => { },
                pollIntervalMs: 25, maxWaitMs: 75);
            check(result.Bounds == offscreen && now == 75 && sleeps == 3,
                "Permanently off-screen click bounds time out cleanly at maxWaitMs");
        }

        // WaitForStablePointerBounds: recently scrolled + empty initial bounds realizes into visible bounds.
        {
            long now = 0;
            var visible = new ElementBounds(200, 500, 180, 24);
            var first = new PointerBoundsSample<int>(null, window, 1);
            PointerBoundsSample<int>[] polls = [new(visible, window, 2), new(visible, window, 3)];
            var idx = 0;
            var result = ScrollSettling.WaitForStablePointerBounds(
                first, recentlyScrolled: true,
                () => polls[Math.Min(idx++, polls.Length - 1)],
                () => now, ms => now += ms, () => { },
                pollIntervalMs: 25, maxWaitMs: 500);
            check(result.Bounds == visible && idx == 2,
                "Recently scrolled click waits for empty virtualized bounds to realize and stabilize");
        }

        // WaitForStablePointerBounds: cancellation propagates immediately.
        {
            long now = 0;
            var cancelled = false;
            var first = new PointerBoundsSample<int>(new ElementBounds(200, 1450, 180, 24), window, 1);
            try
            {
                ScrollSettling.WaitForStablePointerBounds(
                    first, recentlyScrolled: true,
                    () => first, () => now, ms => now += ms,
                    () => throw new OperationCanceledException(),
                    pollIntervalMs: 25, maxWaitMs: 500);
            }
            catch (OperationCanceledException) { cancelled = true; }
            check(cancelled && now == 0, "Pointer bounds settle wait propagates cancellation immediately");
        }

        // ScrollSettling.Wait respects CancellationToken promptly.
        {
            using var cts = new CancellationTokenSource();
            cts.Cancel();
            var cancelled = false;
            try { ScrollSettling.Wait(cts.Token, 5000); }
            catch (OperationCanceledException) { cancelled = true; }
            check(cancelled, "ScrollSettling.Wait throws immediately when cancellation is already requested");
        }

        // InputFocus.ResolveRecipient: preserves existing child-control focus without calling SetFocus.
        {
            nint top = 0x1000, child = 0x1001, sibling = 0x2000;
            var setFocusCalls = 0;
            var recipient = InputFocus.ResolveRecipient(
                top, () => child, (parent, h) => parent == top && h == child, _ => setFocusCalls++);
            check(recipient == child && setFocusCalls == 0,
                "Existing child-control focus is preserved without calling SetFocus on top-level window");

            // Existing top-level focus is also preserved without redundant SetFocus.
            recipient = InputFocus.ResolveRecipient(
                top, () => top, (parent, h) => parent == top && h == child, _ => setFocusCalls++);
            check(recipient == top && setFocusCalls == 0,
                "Existing top-level window focus is preserved without redundant SetFocus");

            // No focus (0): calls SetFocus(top) and picks up the redirected child focus.
            nint currentFocus = 0;
            recipient = InputFocus.ResolveRecipient(
                top, () => currentFocus, (parent, h) => parent == top && h == child,
                h => { setFocusCalls++; if (h == top) currentFocus = child; });
            check(recipient == child && setFocusCalls == 1,
                "Unfocused thread calls SetFocus(window) and resolves redirected child focus");

            // Sibling window focused on same UI thread: calls SetFocus(top) to redirect to selected window.
            setFocusCalls = 0;
            currentFocus = sibling;
            recipient = InputFocus.ResolveRecipient(
                top, () => currentFocus, (parent, h) => parent == top && h == child,
                h => { setFocusCalls++; if (h == top) currentFocus = child; });
            check(recipient == child && setFocusCalls == 1,
                "Sibling window focus on same UI thread calls SetFocus(window) and switches to selected window");

            // Minimized window where SetFocus fails (focus stays 0 or sibling): falls back to top-level window handle.
            setFocusCalls = 0;
            currentFocus = sibling;
            recipient = InputFocus.ResolveRecipient(
                top, () => currentFocus, (parent, h) => parent == top && h == child,
                _ => setFocusCalls++);
            check(recipient == top && setFocusCalls == 1,
                "When SetFocus fails to move focus into selected window, recipient falls back to selected window handle");
        }

        // The original native failure remains distinguishable, including after the STA completed its work.
        foreach (var posted in new[] { false, true })
        {
            foreach (var code in new[] { "INPUT_BLOCKED", "WINDOW_CHANGED", "AX_TIMEOUT", "NATIVE_CANCELLED" })
            {
                var operation = new WindowDispatch { Posted = posted };
                try
                {
                    operation.Run(() => code == "NATIVE_CANCELLED" ? Task.FromCanceled(new CancellationToken(true))
                        : Task.FromException(new NativeFailure(code, "original"))).GetAwaiter().GetResult();
                    throw new Exception("Expected a dispatch failure");
                }
                catch (OperationCanceledException cancelled) when (!posted && code == "NATIVE_CANCELLED")
                {
                    check(cancelled.CancellationToken.IsCancellationRequested, "Pre-dispatch cancellation still signals cancellation");
                }
                catch (NativeFailure error)
                {
                    check(error.Code == code && error.Message.Contains("partial") == posted,
                        "Preserve the cause and flag only actual partial delivery: " + code);
                    if (code == "INPUT_BLOCKED") check(error.Message.Contains("No window messages") == !posted,
                        "A refused first post explicitly reports zero delivery, never after a partial dispatch");
                    if (code != "NATIVE_CANCELLED") check(error.Message.Contains("original"), "Preserve diagnostics");
                }
            }
        }

        // InputFocus.RequirePosted: surfaces WINDOW_CHANGED or INPUT_BLOCKED instead of silent character loss.
        {
            var validityChecks = 0;
            InputFocus.RequirePosted(true, () => { validityChecks++; return false; }, 0);
            check(validityChecks == 0, "Successful PostMessage does not query recipient validity");

            refuses(() => InputFocus.RequirePosted(false, () => false, 1400), "WINDOW_CHANGED");
            try
            {
                InputFocus.RequirePosted(false, () => true, 1816);
                throw new Exception("Expected INPUT_BLOCKED failure");
            }
            catch (NativeFailure failure)
            {
                check(failure.Code == "INPUT_BLOCKED" && failure.Message.Contains("1816", StringComparison.Ordinal),
                    "PostMessage failure on valid recipient throws INPUT_BLOCKED with Win32 error code");
            }
        }
    }
}
