// Bounds stability helpers for asynchronous scroll actions and element-targeted pointer operations.
using System.Windows;

namespace DeepSeek.Cua.Windows;

internal readonly record struct ElementBounds(double Left, double Top, double Width, double Height)
{
    internal bool IsValid =>
        double.IsFinite(Left) && double.IsFinite(Top) && double.IsFinite(Width) && double.IsFinite(Height)
        && Width >= 0 && Height >= 0;

    internal double Right => Left + Width;
    internal double Bottom => Top + Height;
    internal double CenterX => Left + Width / 2;
    internal double CenterY => Top + Height / 2;

    internal static ElementBounds? FromRect(Rect rect) =>
        rect.IsEmpty ? null : new ElementBounds(rect.X, rect.Y, rect.Width, rect.Height);
}

internal readonly record struct PointerBoundsSample<TGeometry>(ElementBounds? Bounds, Win32.Rect WindowPixels, TGeometry Geometry);

internal static class ScrollSettling
{
    internal const int PollIntervalMs = 25;
    internal const int ScrollIntoViewMaxWaitMs = 450;
    internal const int PointerSettleMaxWaitMs = 500;
    internal const int RecentScrollWindowMs = 500;
    internal const double PositionTolerancePx = 1.0;

    internal static bool IsScrollIntoViewAction(string action) =>
        string.Equals(action, "ScrollItem.ScrollIntoView", StringComparison.Ordinal);

    internal static bool IsScrollAction(string action) =>
        IsScrollIntoViewAction(action) || action.StartsWith("Scroll.", StringComparison.Ordinal);

    // Matches WindowState.Point coordinate bounds: [0, Width) x [0, Height) relative to the window's top-left pixel.
    internal static bool IsCenterInWindow(ElementBounds bounds, Win32.Rect windowPixels)
    {
        if (!bounds.IsValid || windowPixels.Width <= 0 || windowPixels.Height <= 0) return false;
        var x = bounds.CenterX - windowPixels.Left;
        var y = bounds.CenterY - windowPixels.Top;
        return double.IsFinite(x) && double.IsFinite(y)
            && x >= 0 && y >= 0 && x < windowPixels.Width && y < windowPixels.Height;
    }

    internal static bool AreBoundsClose(ElementBounds first, ElementBounds second, double tolerance = PositionTolerancePx)
    {
        if (!first.IsValid || !second.IsValid) return false;
        return Math.Abs(first.Left - second.Left) <= tolerance
            && Math.Abs(first.Top - second.Top) <= tolerance
            && Math.Abs(first.Right - second.Right) <= tolerance
            && Math.Abs(first.Bottom - second.Bottom) <= tolerance;
    }

    internal static bool IsRecentlyScrolled(long? lastScrollTick, long nowTick, int windowMs = RecentScrollWindowMs) =>
        lastScrollTick is { } tick && nowTick >= tick && nowTick - tick < windowMs;

    internal static void Wait(CancellationToken cancellation, int delayMs)
    {
        if (delayMs <= 0) return;
        if (!cancellation.CanBeCanceled)
        {
            Thread.Sleep(delayMs);
            return;
        }
        if (cancellation.WaitHandle.WaitOne(delayMs))
            cancellation.ThrowIfCancellationRequested();
    }

    internal static ElementBounds? WaitAfterScrollIntoView(
        ElementBounds? before,
        Win32.Rect beforeWindow,
        Func<(ElementBounds? Bounds, Win32.Rect WindowPixels)> sample,
        Func<long> clock,
        Action<int> sleep,
        Action check,
        int pollIntervalMs = PollIntervalMs,
        int maxWaitMs = ScrollIntoViewMaxWaitMs,
        double tolerance = PositionTolerancePx)
    {
        check();
        var (first, firstWindow) = sample();
        if (before is { } beforeBounds && IsCenterInWindow(beforeBounds, beforeWindow)
            && first is { } firstBounds && IsCenterInWindow(firstBounds, firstWindow)
            && AreBoundsClose(beforeBounds, firstBounds, tolerance))
        {
            return firstBounds;
        }

        var started = clock();
        var previous = first;
        while (true)
        {
            check();
            var remaining = maxWaitMs - (clock() - started);
            if (remaining <= 0) return previous;
            sleep((int)Math.Min(pollIntervalMs, remaining));
            check();
            var (current, currentWindow) = sample();
            if (current is { } currentBounds && IsCenterInWindow(currentBounds, currentWindow)
                && previous is { } previousBounds && AreBoundsClose(previousBounds, currentBounds, tolerance))
            {
                return currentBounds;
            }
            previous = current;
        }
    }

    internal static PointerBoundsSample<TGeometry> WaitForStablePointerBounds<TGeometry>(
        PointerBoundsSample<TGeometry> first,
        bool recentlyScrolled,
        Func<PointerBoundsSample<TGeometry>> sample,
        Func<long> clock,
        Action<int> sleep,
        Action check,
        int pollIntervalMs = PollIntervalMs,
        int maxWaitMs = PointerSettleMaxWaitMs,
        double tolerance = PositionTolerancePx)
    {
        if (!recentlyScrolled && (first.Bounds is null || IsCenterInWindow(first.Bounds.Value, first.WindowPixels)))
            return first;

        var started = clock();
        var previous = first;
        while (true)
        {
            check();
            var remaining = maxWaitMs - (clock() - started);
            if (remaining <= 0) return previous;
            sleep((int)Math.Min(pollIntervalMs, remaining));
            check();
            var current = sample();
            if (current.Bounds is { } currentBounds && IsCenterInWindow(currentBounds, current.WindowPixels)
                && previous.Bounds is { } previousBounds && AreBoundsClose(previousBounds, currentBounds, tolerance))
            {
                return current;
            }
            previous = current;
        }
    }
}
