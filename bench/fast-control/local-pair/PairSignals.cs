// Pure event policy shared by the WinForms target and the offline checks.
sealed class PairSignals
{
    public int Activations { get; private set; }
    public long? FirstActivationMs { get; private set; }
    public bool? ForegroundAtActivation { get; private set; }
    public long? FirstMouseDownMs { get; private set; }
    public bool Touched { get { return FirstMouseDownMs.HasValue; } }

    // A notification is not proof of input. Keep the first occurrence even if
    // shutdown causes later messages. Both kinds of event still stop the run.
    public bool OnActivation(string phase, long ms, bool? foreground)
    {
        if (Activations++ == 0)
        {
            FirstActivationMs = ms;
            ForegroundAtActivation = foreground;
        }
        return phase != "observed" && phase != "stopped";
    }

    public bool OnMouseDown(string phase, long ms)
    {
        if (!Touched) FirstMouseDownMs = ms;
        return phase != "observed" && phase != "stopped";
    }
}
