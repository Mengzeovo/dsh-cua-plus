#if CUA_FAST_FORM_GUARD
using System.Text.Json;
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;

// Exercise the exact admission and last-write seams with no desktop or model access.
internal static class FastFormChecks
{
    internal static void Run(Action<bool, string> check, Action<Action, string> refuses)
    {
        // GW_ENABLEDPOPUP can be NULL even for an enabled, visible top-level WinForms target.
        nint Probe(nint hint, bool enabled, bool complete, params (nint Window, nint Root)[] visible) =>
            BatchGuard.VerifiedPopup(202, hint, enabled, complete, visible);
        check(Probe(0, true, true, (101, 101), (202, 202)) == 202, "NULL popup hint requires a complete independent observation");
        check(Probe(0, true, true, (202, 202), (203, 202)) == 203, "An owned dialog blocks even if the popup hint is NULL");
        check(Probe(202, true, true, (202, 202), (203, 202)) == 203, "A self hint cannot hide a visible dialog");
        check(Probe(0, false, true, (202, 202)) == 0, "A disabled owner blocks");
        check(Probe(0, true, false, (202, 202)) == 0, "An incomplete enumeration blocks");
        check(Probe(0, true, true, (101, 101)) == 0, "Target missing from the current desktop");
        check(Probe(0, true, true, (202, 202), (101, 0)) == 0, "Unknown ownership blocks");
        check(Probe(203, true, true, (202, 202)) == 203, "An unresolved native popup is never cleared by enumeration");
        // The private arm request must opt into exactly the F+ edit budget.
        static NativeRequest Plan(int count) => NativeRequest.Parse(JsonSerializer.SerializeToElement(new
        {
            id = "plan", method = "armBatchGuard",
            @params = new { appHandle = "app", windowId = "202", snapshotId = "s0", durationMs = 1000, editCount = count },
        }));
        foreach (var count in new[] { 0, 1, 2, 4 }) refuses(() => Plan(count), "INVALID_ARGUMENT");
        var arm = BatchGuard.ParseArmParams(Plan(3).Params);
        check(arm.Window == 202, "Three edits may be planned only on the bound window");

        var owner = Guid.NewGuid();
        var controller = Guid.NewGuid();
        object target = new();
        long now = 100;
        nint foreground = 202;
        nint popup = 202;
        var guard = new BatchGuard(new(() => now, () => false, () => foreground,
            h => h == 203 ? 202 : h, (_, _, _) => target, _ => popup));
        var spec = new BatchGuardSpec(owner, "app", 202, 33, target, 1000, 0, controller);
        refuses(() => guard.Arm(spec), "GUARD_FOREGROUND_UNSAFE");
        foreground = 203; // Owned modal is not an independent foreground.
        refuses(() => guard.Arm(spec), "GUARD_FOREGROUND_UNSAFE");
        foreground = 101;
        popup = 203;
        refuses(() => guard.Arm(spec), "GUARD_POPUP_PRESENT");
        popup = 0;
        refuses(() => guard.Arm(spec), "GUARD_POPUP_UNKNOWN");
        popup = 202;
        var id = guard.Arm(spec).GuardId;
        guard.OnConnectionClosed(Guid.NewGuid());
        check(guard.Status(id) is { Active: true }, "An unrelated disconnect is harmless");
        guard.OnConnectionClosed(controller);
        check(guard.Status(id) is { Active: false, StopReason: "connection-closed" }, "Losing control must revoke the lease");
        guard.RequireController(controller, Guid.Parse(id));
        refuses(() => guard.RequireController(owner, Guid.Parse(id)), "GUARD_NOT_FOUND");

        id = guard.Arm(spec).GuardId;
        BatchGuardPerformHandle Enter(string method) => guard.EnterProtectedPerform(owner, method, 202, true, now, id);
        void Deny(Action act) => refuses(act, "BATCH_GUARD_STOPPED");
        Deny(() => Enter("invoke"));
        Deny(() => Enter("typeText"));
        Deny(() => guard.EnterProtectedPerform(controller, "setValue", 202, true, now, id));
        Deny(() => guard.EnterProtectedPerform(owner, "setValue", 202, true, now));
        var edit = Enter("setValue");
        Deny(() => Enter("setValue"));
        Deny(() => guard.CheckDispatch(owner, "app", 202, id));
        void Write(string method, string snap) => guard.CheckDispatch(owner, "app", 202, id, method, snap);
        Write("setValue", "first");
        Deny(() => Write("setValue", "first"));
        guard.AfterPerform(owner, 202, 33, now);
        guard.ExitPerform(edit);
        Deny(() => Enter("setValue"));
        var confirm = Enter("invoke");
        Deny(() => Write("invoke", "first"));
        Write("invoke", "second");
        Deny(() => Write("invoke", "second"));
        guard.ExitPerform(confirm); // Receipt lost, never replay.
        Deny(() => Enter("invoke"));
        check(guard.Disarm(id)!.Events.Count(e => e.Kind == "write-check") == 2, "One edit and one confirmation");

        var three = spec with { EditCount = arm.EditCount };
        id = guard.Arm(three).GuardId;
        for (int i = 0; i < 3; i++)
        {
            Deny(() => Enter("invoke"));
            edit = Enter("setValue");
            if (i > 0) Deny(() => Write("setValue", "e0"));
            Write("setValue", $"e{i}");
            guard.AfterPerform(owner, 202, 33, now);
            guard.ExitPerform(edit);
        }
        Deny(() => Enter("setValue"));
        confirm = Enter("invoke");
        Deny(() => Write("invoke", "e0"));
        Write("invoke", "receipt");
        guard.AfterPerform(owner, 202, 33, now);
        guard.ExitPerform(confirm);
        Deny(() => Enter("invoke"));
        check(guard.Disarm(id)!.Events.Count(e => e.Kind == "write-check") == 4, "Three edits then exactly one confirmation");

        id = guard.Arm(three).GuardId;
        edit = Enter("setValue");
        Write("setValue", "lost");
        guard.ExitPerform(edit); // No AfterPerform: the edit is uncertain, never retry it.
        Deny(() => Enter("setValue"));
        Deny(() => Enter("invoke"));
        guard.Disarm(id);

        id = guard.Arm(spec).GuardId;
        const string raw = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        string tagged = $"fast:{id}:{raw}";
        NativeRequest Request(string snapshot) => NativeRequest.Parse(JsonSerializer.SerializeToElement(new
        {
            id = "one", method = "setValue",
            @params = new { appHandle = "app", windowId = "202", elementId = "42/999", snapshotId = snapshot, value = "one" },
        }));
        var request = guard.BindFastRequest(owner, Request(tagged), out var bound);
        check(bound == id && request.Params.GetProperty("snapshotId").GetString() == raw, "Explicit guard binds before queue");
        Deny(() => guard.BindFastRequest(owner, Request(raw), out _));
        Deny(() => guard.BindFastRequest(controller, Request(tagged), out _));
        Deny(() => guard.BindFastRequest(owner, Request("fast:broken"), out _));
        guard.Disarm(id);
        Deny(() => guard.BindFastRequest(owner, Request(tagged), out _));
        guard.BindFastRequest(owner, Request(raw), out bound);
        check(bound is null, "Ordinary operation unaffected after disarm");

        foreach (string cause in new[] { "raw", "popup", "peer", "disconnect", "cancel", "expiry", "rebuilt", "foreground" })
        {
            id = guard.Arm(spec).GuardId;
            edit = Enter("setValue");
            guard.OnExternalInput(101, 55, now);
            guard.BeforeOrdinaryPerform(controller, 101);
            Write("setValue", "edit");
            guard.AfterPerform(owner, 202, 33, now);
            guard.ExitPerform(edit);
            confirm = Enter("invoke");
            switch (cause)
            {
                case "raw": guard.OnExternalInput(203, 33, now); break;
                case "popup": popup = 203; break;
                case "peer": guard.BeforeOrdinaryPerform(controller, 202); break;
                case "disconnect": guard.OnConnectionClosed(owner); break;
                case "cancel": guard.Cancel(Guid.Parse(id), "cancelled", "cancelled"); break;
                case "expiry": now += 1000; break;
                case "rebuilt": target = new(); break;
                case "foreground": guard.OnWindowEvent(id, RecipientLifetime.Foreground, 202); break;
            }
            Deny(() => Write("invoke", "confirm"));
            guard.ExitPerform(confirm);
            var final = guard.Disarm(id)!;
            check(final.Stopped && final.Events.Count(evt => evt.Kind == "write-check") == 1,
                $"No confirm issued after {cause}");
            popup = 202;
            target = spec.InstanceToken;
        }
        id = guard.Arm(spec).GuardId;
        edit = Enter("setValue");
        guard.OnWindowEvent(id, RecipientLifetime.Show, 203);
        Deny(() => Write("setValue", "new"));
        guard.ExitPerform(edit);
        check(guard.Disarm(id)!.StopReason == "dialog-shown", "A nonactivating owned dialog must also stop an edit");

        id = guard.Arm(spec).GuardId;
        popup = 203;
        check(guard.Status(id) is { Stopped: true, StopReason: "dialog-shown" },
            "An already-visible popup must stop a condition wait without a subsequent action");
        guard.Disarm(id);
        popup = 202;
        id = guard.Arm(spec).GuardId;
        guard.Cancel(Guid.Parse(id), "cancelled", "cancelled");
        Deny(() => guard.BindFastRequest(owner, Request(raw), out _));
        guard.Disarm(id);
    }
}
#endif
