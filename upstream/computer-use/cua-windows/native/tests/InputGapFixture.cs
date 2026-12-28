// The portable tests compile the production executor loop with controlled clock, delay and action endpoints.
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed class ClientState { }

internal sealed class MtaDispatcher
{
    internal void EnqueueRelease(Action release) => release();
}

internal sealed class WindowState
{
    internal bool IsCurrent => true;
}

internal sealed class RequestContext
{
    internal NativeConfig Config { get; init; } = new(
        8192, 8192, 5000, 0, 5000, 5000, 1000, 50, 5000, 50,
        new InputGapConfig(null, new InputGapPolicy(1000, 4000, InputEvents.Keyboard), new InputGapPolicy(500, 1000, InputEvents.All)));
#if CUA_FAST_FORM_GUARD
    internal Action? FastFormWrite { get; set; }
#endif
    internal TimeSpan Elapsed => TimeSpan.Zero;
    internal CancellationToken Cancellation => CancellationToken.None;
    internal MtaDispatcher Mta { get; } = new();
    internal T Ax<T>(Func<T> call) => call();
    internal void Check() => Cancellation.ThrowIfCancellationRequested();
}

internal sealed partial class DesktopExecutor(SemaphoreSlim queue, Func<long> clock, Func<InputEvents, long?> sample,
    Func<int, CancellationToken, Task> wait, Func<Func<Func<Task>, Task>, Task<object>> action)
{
    /// <summary>An executor whose action never waits outside the desktop slot.</summary>
    internal DesktopExecutor(SemaphoreSlim queue, Func<long> clock, Func<InputEvents, long?> sample,
        Func<int, CancellationToken, Task> wait, Func<Task<object>> action) : this(queue, clock, sample, wait, _ => action()) { }

    private long InputClock() => clock();
    private long? IdleTime(ClientState state, InputEvents events) => sample(events);
    private Task WaitForProbeAsync(int milliseconds, CancellationToken token) => wait(milliseconds, token);
    private Task<object> ExecuteAdmitted(NativeRequest request, ClientState state, RequestContext context,
        Func<Func<Task>, Task> outside) => action(outside);

    internal Task<object> Run(string method, InputGapPolicy? policy, CancellationToken token = default) =>
        ExecuteWithInputGapAsync(new NativeRequest("test", method, default), new(), new(), policy, token);
}
