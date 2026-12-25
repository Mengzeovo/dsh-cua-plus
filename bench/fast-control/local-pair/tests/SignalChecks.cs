using System;

static class SignalChecks
{
    static void Require(bool ok, string message)
    {
        if (!ok) throw new Exception(message);
    }

    static void Main()
    {
        var b = new PairSignals();
        bool stop = b.OnActivation("shown", 1421, false);
        Require(!b.Touched, "B.Activated was mistaken for a mouse press");
        Require(stop, "an activation is still a stop even before A starts");
        Require(b.Activations == 1 && b.FirstActivationMs == 1421 && b.ForegroundAtActivation == false, "retain activation evidence");
        b.OnActivation("stopped", 1423, true);
        Require(b.Activations == 2 && b.FirstActivationMs == 1421 && b.ForegroundAtActivation == false, "do not overwrite first activation");
        foreach (var phase in new[] { "opening", "shown", "armed", "ready", "received" })
        {
            foreach (bool? owner in new bool?[] { true, false, null })
            {
                var current = new PairSignals();
                Require(current.OnActivation(phase, 90, owner) && !current.Touched, "activation must stop without claiming a press");
                Require(!current.OnMouseDown("stopped", 93), "late mouse cannot restart or replace a stop");
                Require(current.FirstMouseDownMs == 93 && current.FirstActivationMs == 90, "do not erase either signal");
            }
            var press = new PairSignals();
            Require(press.OnMouseDown(phase, 50) && press.Touched && press.Activations == 0, "mouse must stop independently");
            press.OnMouseDown("stopped", 60);
            Require(press.FirstMouseDownMs == 50, "keep first mouse time");
        }
        Console.WriteLine("activation vs mouse, unknown foreground and post-start stops verified");
    }
}
