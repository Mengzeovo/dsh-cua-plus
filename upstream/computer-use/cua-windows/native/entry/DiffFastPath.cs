// Six-gate + scroll-safety O(1) reuse decision for empty-notice showDiff observations.
using System.Runtime.InteropServices;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal readonly record struct WindowMetrics(int Width, int Height, uint Dpi);

internal readonly record struct SnapshotBaseline(
    bool Complete,
    nint Scope,
    nint WindowId,
    int WindowCount,
    WindowMetrics Metrics,
    string? RootRuntimeId,
    long ScrollGeneration);

internal readonly record struct DiffReadState(
    nint SelectedWindow,
    WindowMetrics Metrics,
    long ScrollGeneration,
    bool RecentlyScrolled);

internal readonly record struct DiffReadDecision(bool UsedFastPath, string? RootRuntimeId);

internal static class DiffFastPath
{
    internal static DiffReadDecision TryReuseBaseline(
        bool showDiff,
        NotificationBatch? batch,
        SnapshotBaseline? previous,
        DiffReadState current,
        Func<bool> isWindowCurrent,
        Func<int[]?> readRootRuntimeId,
        Action check)
    {
        if (!showDiff) return default;
        if (batch is not { Notices: { Length: 0 } }) return default;
        if (previous is not { Complete: true, WindowCount: 1 } prior) return default;
        if (prior.Scope != current.SelectedWindow || prior.WindowId != current.SelectedWindow) return default;
        if (string.IsNullOrEmpty(prior.RootRuntimeId)) return default;
        if (current.Metrics != prior.Metrics) return default;
        if (current.RecentlyScrolled || current.ScrollGeneration != prior.ScrollGeneration) return default;
        if (!isWindowCurrent()) return default;

        check();
        int[]? parts;
        try
        {
            parts = readRootRuntimeId();
        }
        catch (Exception error) when (error is not OperationCanceledException and not NativeFailure
            && error is COMException or InvalidOperationException)
        {
            check();
            return default;
        }

        var rootId = AccessibilityTreeRead.RequireRuntimeId(parts);
        if (!string.Equals(rootId, prior.RootRuntimeId, StringComparison.Ordinal)) return default;
        return new(true, rootId);
    }
}
