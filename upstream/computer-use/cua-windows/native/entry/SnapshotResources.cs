// Reference-counted ownership of snapshot-scoped resources with MTA-thread disposal.
namespace DeepSeek.Cua.Windows;

internal sealed class SnapshotResources : IDisposable
{
    private readonly Action<Action>? scheduleRelease;
    private readonly bool trackCom;
    private List<IDisposable>? owned;
    private int refCount = 1;

    internal SnapshotResources(Action<Action>? scheduleRelease = null, bool trackCom = false)
    {
        this.scheduleRelease = scheduleRelease;
        this.trackCom = trackCom;
        if (trackCom) ComOwnershipTracker.SnapshotCreated();
    }

    internal bool IsComBacked => trackCom;
    internal int RefCount => Volatile.Read(ref refCount);
    internal int TrackedCount => owned?.Count ?? 0;

    internal void Track(IDisposable resource)
    {
        if (Volatile.Read(ref refCount) <= 0)
        {
            SafeDispose(resource);
            throw new ObjectDisposedException(nameof(SnapshotResources));
        }
        (owned ??= []).Add(resource);
    }

    // Releases any tracked resource not present in retained immediately on the caller thread (MTA during walk).
    internal void TrimTo(HashSet<IDisposable> retained)
    {
        if (owned is null || owned.Count == 0) return;
        List<IDisposable>? kept = null;
        for (var i = owned.Count - 1; i >= 0; i--)
        {
            var item = owned[i];
            if (retained.Contains(item))
            {
                (kept ??= new List<IDisposable>(retained.Count)).Add(item);
            }
            else
            {
                SafeDispose(item);
            }
        }
        owned = kept;
    }

    internal bool TryAddRef()
    {
        while (true)
        {
            var current = Volatile.Read(ref refCount);
            if (current <= 0) return false;
            if (Interlocked.CompareExchange(ref refCount, current + 1, current) == current)
                return true;
        }
    }

    internal void Release(bool aborted = false)
    {
        while (true)
        {
            var current = Volatile.Read(ref refCount);
            if (current <= 0) return;
            if (Interlocked.CompareExchange(ref refCount, current - 1, current) != current)
                continue;
            if (current != 1) return;
            var toRelease = Interlocked.Exchange(ref owned, null);
            void DisposeAll()
            {
                if (toRelease is not null)
                {
                    for (var i = toRelease.Count - 1; i >= 0; i--)
                        SafeDispose(toRelease[i]);
                }
                if (trackCom) ComOwnershipTracker.SnapshotReleased(aborted);
            }
            if (scheduleRelease is not null && (toRelease is { Count: > 0 } || trackCom))
                scheduleRelease(DisposeAll);
            else
                DisposeAll();
            return;
        }
    }

    public void Dispose() => Release();

    private static void SafeDispose(IDisposable item)
    {
        try { item.Dispose(); }
        catch { /* Every remaining owned resource must still be disposed. */ }
    }
}

internal sealed class SnapshotPin : IDisposable
{
    private SnapshotResources? resources;

    private SnapshotPin(SnapshotResources resources) => this.resources = resources;

    internal static SnapshotPin? TryCreate(SnapshotResources resources) =>
        resources.TryAddRef() ? new SnapshotPin(resources) : null;

    public void Dispose() => Interlocked.Exchange(ref resources, null)?.Release();
}
