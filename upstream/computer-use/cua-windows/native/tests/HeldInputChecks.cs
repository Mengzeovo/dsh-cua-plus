// The receiver records accepted dispatches and can refuse an individual down or up.
using System.Text.Json;
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;

internal static class HeldInputChecks
{
    internal static void Run(Action<bool, string> check, Action<Action, string> refuses)
    {
        static Task OnDesktop(Action action, CancellationToken cancellation)
        {
            cancellation.ThrowIfCancellationRequested();
            action();
            return Task.CompletedTask;
        }

        var a = Guid.NewGuid();
        var b = Guid.NewGuid();
        var target = new HeldInputs.Target("app", 72);
        var events = new List<string>();
        var blocked = false;
        void Receive(Win32.Input input)
        {
            if (blocked) throw new NativeFailure("INPUT_BLOCKED", "SendInput returned zero");
            var isKey = input.Type == 1;
            var control = isKey ? input.Data.Keyboard.Key : (ushort)1;
            var up = isKey ? (input.Data.Keyboard.Flags & 2) != 0 : input.Data.Mouse.Flags == 4;
            events.Add($"{control}:{(up ? "up" : "down")}");
        }
        foreach (var disconnect in new[] { false, true })
        {
            long time = 0;
            var history = new WindowActivity(() => time);
            history.Connect(a, 0, null, simulateUserInput: true);
            history.Connect(b, 30_000, null);
            var cleanup = new HeldInputs(_ => { }, (actor, held, keyboard) => history.Posted(actor, held.Window, 9, keyboard));
            using var slot = new SemaphoreSlim(1, 1);
            try
            {
                foreach (var keyboard in new[] { false, true })
                {
                    history.Dispatch(b, "editor", 72, 9);
                    var input = new Win32.Input { Type = keyboard ? 1u : 0u };
                    cleanup.Down(a, target, 1, "test", input, input, default);
                    time += 5000;
                    if (disconnect) cleanup.ReleaseOnDisconnect(a, slot, 1000, OnDesktop).GetAwaiter().GetResult();
                    else cleanup.Release(a, default);
                    check(history.IdleTime(b, InputEvents.All, null) == 0 && (history.IdleTime(b, InputEvents.Keyboard, null) == 0) == keyboard,
                        "A cleanup release refreshes the corresponding input gap");
                    check(history.Take(b).Single().Source == "external-input", "A simulated cleanup release reaches the watched window");
                }
            }
            finally { history.Disconnect(a); history.Disconnect(b); }
        }

        var inputs = new HeldInputs(Receive);

        bool Key(Guid connection, ushort key, string name, CancellationToken cancellation = default)
            => inputs.Down(connection, target, key, name,
                new() { Type = 1, Data = new() { Keyboard = new() { Key = key } } },
                new() { Type = 1, Data = new() { Keyboard = new() { Key = key, Flags = 2 } } },
                cancellation);

        refuses(() => inputs.Up(a, "app", 72, "shift", true), "INPUT_NOT_HELD");
        check(events.Count == 0, "No up is sent for a key the helper never pressed");
        blocked = true;
        refuses(() => Key(a, 16, "shift"), "INPUT_BLOCKED");
        check(inputs.Get(a).Length == 0, "A refused down does not cause an up");
        blocked = false;
        check(Key(a, 16, "shift"), "Record the accepted keyboard down");
        check(inputs.Down(a, target, 1, "left",
            new() { Data = new() { Mouse = new() { Flags = 2 } } },
            new() { Data = new() { Mouse = new() { Flags = 4 } } }, default), "Record the accepted mouse down");
        inputs.RequireMotionRoute(a, "app", 72, true);
        refuses(() => inputs.RequireMotionRoute(a, "app", 72, false), "INPUT_BUSY");
        var local = new HeldInputs(_ => { });
        local.RecordWindowEvent(a, new("app", 72, 71), 1, "left", false, true, () => true);
        local.RequireMotionRoute(a, "app", 72, false);
        refuses(() => local.RequireMotionRoute(a, "app", 72, true), "INPUT_BUSY");
        local.Release(a, default);
        local.RequireMotionRoute(a, "app", 72, true);
        check(Key(a, 87, "w") && !Key(a, 87, "w"), "A repeated key does not duplicate a hold");
        refuses(() => Key(b, 87, "w"), "INPUT_BUSY");
        foreach (var other in new[] { new HeldInputs.Target("app", 73), new HeldInputs.Target("other-app", 72) })
            refuses(() => inputs.Down(a, other, 87, "w",
                new() { Type = 1, Data = new() { Keyboard = new() { Key = 87 } } },
                new() { Type = 1, Data = new() { Keyboard = new() { Key = 87, Flags = 2 } } }, default), "INPUT_BUSY");
        refuses(() => inputs.RequireAvailable(1), "INPUT_BUSY");
        // The check that a down makes before its prepare frame refuses the same holders and records nothing.
        var heldBefore = (inputs.Get(a).Length, events.Count);
        refuses(() => inputs.RequireDownAvailable(b, target, 87, "w"), "INPUT_BUSY");
        refuses(() => inputs.RequireDownAvailable(a, new HeldInputs.Target("app", 73), 87, "w"), "INPUT_BUSY");
        refuses(() => inputs.RequireDownAvailable(a, target, 1, "right"), "INPUT_BUSY");
        inputs.RequireDownAvailable(a, target, 87, "w");
        inputs.RequireDownAvailable(b, target, 68, "d");
        check((inputs.Get(a).Length, events.Count) == heldBefore && inputs.Get(b).Length == 0,
            "Checking whether a down is available records and sends nothing");
        {
            // A down that the ledger refuses while it resolves sends no prepare frame.
            var frames = 0;
            var prepare = new OperationPrepare(_ => { frames++; return Task.CompletedTask; });
            refuses(() => OperationPrepare.Execute(prepare, "call-1", 5000, () => TimeSpan.Zero, CancellationToken.None, wait => wait(),
                () => { inputs.RequireDownAvailable(b, target, 87, "w"); return Task.FromResult(true); },
                _ => null, _ => { }, _ => Task.FromResult(true)).GetAwaiter().GetResult(), "INPUT_BUSY");
            check(frames == 0, "A down that another connection holds is refused before its prepare frame");
        }
        {
            // Another connection presses the left button while a left click waits for the client's answer.
            var buttons = new HeldInputs(_ => { });
            var performed = false;
            OperationPrepare? prepare = null;
            prepare = new(_ =>
            {
                buttons.Down(a, target, 1, "left",
                    new() { Data = new() { Mouse = new() { Flags = 2 } } },
                    new() { Data = new() { Mouse = new() { Flags = 4 } } }, default);
                prepare!.Dispatch();
                return Task.CompletedTask;
            });
            refuses(() => OperationPrepare.Execute(prepare, "call-1", 5000, () => TimeSpan.Zero, CancellationToken.None, wait => wait(),
                () => { buttons.RequireAvailable(1); return Task.FromResult(true); },
                _ => new PointerTarget(72, 10, 10, new PointerGesture.Click(1, 0)), _ => { },
                _ => { performed = true; return Task.FromResult(true); }).GetAwaiter().GetResult(), "INPUT_BUSY");
            check(!performed, "A button that another connection presses during the wait refuses the click before input is posted");
        }
        refuses(() => inputs.Up(b, "app", 72, "w", true), "INPUT_NOT_HELD");
        refuses(() => inputs.Up(a, "app", 73, "w", true), "INPUT_NOT_HELD");
        refuses(() => inputs.Up(a, "other-app", 72, "w", true), "INPUT_NOT_HELD");
        check(inputs.Release(b, default).Length == 0, "Another connection releases nothing");
        check(inputs.Get(b).Length == 0 && inputs.Get(a).Length == 3, "State query is connection-scoped");
        var described = JsonSerializer.SerializeToElement(inputs.Get(a), WireJson.Options);
        check(described[0].GetProperty("windowId").GetString() == "72" && described[0].GetProperty("mode").GetString() == "system",
            "Keyboard reminders identify the window and actual desktop mode");
        inputs.Up(a, "app", 72, "shift", true);
        check(Key(a, 16, "shift"), "Explicit up and repress update the dispatch order");
        check(inputs.Release(a, default).Length == 3
            && events.TakeLast(3).SequenceEqual(["16:up", "87:up", "1:up"]), "Release in mixed reverse order, including repress");
        check(inputs.Release(a, default).Length == 0, "Duplicate connection cleanup sends no up");

        var child = target with { Recipient = 11 };
        bool Post(string message, bool posted = true) { events.Add(message); return posted; }
        Key(a, 65, "a");
        inputs.RecordWindowEvent(a, child, 66, "b", keyboard: true, down: true, () => Post("window:b:up"));
        Key(a, 67, "c");
        described = JsonSerializer.SerializeToElement(inputs.Get(a), WireJson.Options);
        check(described.GetArrayLength() == 3 && described[1].GetProperty("mode").GetString() == "window"
            && described[1].GetProperty("key").GetString() == "b", "The reminder includes the window key between A and C");
        var start = events.Count;
        inputs.Release(a, default);
        check(events.Skip(start).SequenceEqual(["67:up", "window:b:up", "65:up"]) && inputs.Get(a).Length == 0,
            "Dispatch the releases in reverse order across system and window input");

        inputs.RecordWindowEvent(a, child, 1, "left", keyboard: false, down: true, () => throw new Exception("Duplicate mouse up"));
        inputs.RecordWindowEvent(a, child, 1, "left", keyboard: false, down: false, () => false);
        Key(a, 65, "a");
        inputs.RecordWindowEvent(a, child, 2, "right", keyboard: false, down: true, () => Post("window:right:up"));
        inputs.RecordWindowEvent(a, child, 66, "b", keyboard: true, down: true, () => throw new NativeFailure("WINDOW_CHANGED", "Window closed"));
        start = events.Count;
        inputs.Release(a, default);
        check(inputs.Get(a).Length == 0 && events.Skip(start).SequenceEqual(["window:right:up", "65:up"]),
            "A lost key recipient does not block cleanup or repeat an explicit mouse up");

        inputs.RecordWindowEvent(a, target, 66, "b", keyboard: true, down: true, () => true);
        check(inputs.Get(a).Length == 0, "A rejected key down has no recipient and creates no hold");
        Key(a, 65, "a");
        inputs.RecordWindowEvent(a, child, 66, "b", keyboard: true, down: true, () => Post("11:b:up", false));
        var next = target with { Recipient = 22 };
        for (var i = 0; i < 2; i++)
            inputs.RecordWindowEvent(a, next, 66, "b", keyboard: true, down: true, () => Post("22:b:up"));
        start = events.Count;
        check(inputs.Release(a, default).Length == 2 && inputs.Get(a).Length == 0
            && events.Skip(start).SequenceEqual(["22:b:up", "11:b:up", "65:up"]),
            "Release once per recipient, omit rejected posts and continue with the earlier system key");

        inputs.RecordWindowEvent(a, child, 119, "f8", true, true, () => Post("11:f8:up"));
        for (var i = 0; i < 2; i++)
            inputs.RecordWindowEvent(a, next, 119, "f8", true, true, () => Post("22:f8:up"));
        start = events.Count;
        refuses(() => inputs.WindowKeyUp(b, target, 119, default), "INPUT_NOT_HELD");
        refuses(() => inputs.WindowKeyUp(a, new("other", 72), 119, default), "INPUT_NOT_HELD");
        refuses(() => inputs.WindowKeyUp(a, new("app", 73), 119, default), "INPUT_NOT_HELD");
        check(events.Count == start && inputs.Get(a).Length == 2, "Refused up does not change any window hold");
        check(inputs.WindowKeyUp(a, target, 119, default) && inputs.Get(a).Length == 1 && events.Last() == "22:f8:up",
            "Explicit release uses the newest receiver, not the focused edit");
        check(inputs.WindowKeyUp(a, target, 119, default) && inputs.Get(a).Length == 0, "Release the older edit independently");
        refuses(() => inputs.WindowKeyUp(a, target, 119, default), "INPUT_NOT_HELD");
        check(inputs.Release(a, default).Length == 0 && events.Skip(start).SequenceEqual(["22:f8:up", "11:f8:up"]),
            "Neither duplicate up nor cleanup can post another F8");

        inputs.RecordWindowEvent(a, child, 13, "enter", true, true, () => Post("regular up"));
        inputs.RecordWindowEvent(a, child, 13, "kp_enter", true, true, () => Post("keypad up"), extended: true);
        described = JsonSerializer.SerializeToElement(inputs.Get(a), WireJson.Options);
        check(described.EnumerateArray().Select(x => x.GetProperty("key").GetString()).SequenceEqual(["enter", "kp_enter"]),
            "Two Enter keys on the same edit must both appear in the window reminder");
        start = events.Count;
        check(inputs.Release(a, default).Length == 2 && events.Skip(start).SequenceEqual(["keypad up", "regular up"]),
            "The extended bit must survive reverse cleanup");

        foreach (var keypadFirst in new[] { false, true })
        {
            var forgotten = new List<bool>();
            bool Hold(bool pad) => inputs.RecordWindowEvent(a, child, 13, pad ? "kp_enter" : "enter", true, true,
                () => Post(pad ? "keypad up" : "regular up"), forgotten.Add, extended: pad);
            check(Hold(keypadFirst) && Hold(!keypadFirst) && !Hold(keypadFirst),
                "Two distinct holds but one matching repeat on the same edit");
            inputs.RequireAvailable(13); // The window has not reserved either system key.
            start = events.Count;
            refuses(() => inputs.WindowKeyUp(b, target, 13, default, keypadFirst), "INPUT_NOT_HELD");
            check(inputs.WindowKeyUp(a, target, 13, default, keypadFirst) && forgotten.SequenceEqual([false]),
                "Retire the requested identity even if the other Enter arrived later");
            refuses(() => inputs.WindowKeyUp(a, target, 13, default, keypadFirst), "INPUT_NOT_HELD");
            described = JsonSerializer.SerializeToElement(inputs.Get(a), WireJson.Options);
            check(described.GetArrayLength() == 1 && described[0].GetProperty("key").GetString() == (keypadFirst ? "enter" : "kp_enter"),
                "Only the other Enter is owed after one explicit release");
            check(inputs.Release(a, default).Length == 1 && inputs.Release(a, default).Length == 0
                && events.Skip(start).SequenceEqual(keypadFirst ? new[] { "keypad up", "regular up" } : new[] { "regular up", "keypad up" }),
                "Failure cleanup and repeated cleanup dispatch only the remaining identity once");
        }

        inputs.RecordWindowEvent(a, child, 120, "f9", true, true, () => Post("f9 up"));
        inputs.RecordWindowEvent(a, child, 13, "enter", true, true, () => Post("regular up"));
        inputs.RecordWindowEvent(a, child, 13, "kp_enter", true, true, () => Post("keypad up"), extended: true);
        start = events.Count;
        try { inputs.WindowKeyUp(a, target, 13, new CancellationToken(true), true); throw new Exception("Expected cancelled keypad up"); }
        catch (OperationCanceledException) { check(events.Count == start && inputs.Get(a).Length == 3, "Cancelled up retains both identities"); }
        using (var queue = new SemaphoreSlim(1, 1))
            inputs.ReleaseOnDisconnect(a, queue, 1000, OnDesktop).GetAwaiter().GetResult();
        check(inputs.Release(a, default).Length == 0 && events.Skip(start).SequenceEqual(["keypad up", "regular up", "f9 up"]),
            "Disconnect releases both Enter keys before F9; another cleanup is silent");

        var retired = new List<bool>();
        inputs.RecordWindowEvent(a, child, 119, "f8", true, true, () => Post("11:f8:up"), forgotten: retired.Add);
        inputs.RecordWindowEvent(a, next, 119, "f8", true, true, () => throw new NativeFailure("WINDOW_CHANGED", "gone"), forgotten: retired.Add);
        start = events.Count;
        refuses(() => inputs.WindowKeyUp(a, target, 119, default), "WINDOW_CHANGED");
        check(events.Count == start && inputs.Get(a).Length == 1 && retired.SequenceEqual([true]),
            "A changed newest receiver retires alone; no fallthrough to the older edit or premature clearing");
        check(inputs.WindowKeyUp(a, target, 119, default) && events.Last() == "11:f8:up" && retired.SequenceEqual([true, false]),
            "The next up takes the remaining receiver; only the last one clears the pressed key");
        retired.Clear();
        var accepted = false;
        inputs.RecordWindowEvent(a, child, 119, "f8", true, true, () => Post("refused", accepted), forgotten: retired.Add);
        check(!inputs.WindowKeyUp(a, target, 119, default) && retired.Count == 0 && inputs.Get(a).Length == 1,
            "An explicit refusal retains the original receiver for cleanup");
        accepted = true;
        check(inputs.Release(a, default).Length == 1 && retired.SequenceEqual([false]), "Cleanup retires its receiver once");
        retired.Clear();
        inputs.RecordWindowEvent(a, child, 119, "f8", true, true, () => false, forgotten: retired.Add);
        check(inputs.Release(a, default).Length == 0 && retired.SequenceEqual([false]), "A refused final cleanup also retires its watch");

        // Same numeric handle, PID, TID and parent. Only the observed lifetime differs.
        var original = new RecipientLifetime(72, 11, 432, 7, 8);
        bool Current() => original.Matches(432, 7, 432, 8, true);
        check(Current() && !original.Matches(432, 0, 432, 8, true) && !original.Matches(432, 7, 0, 8, true)
            && !original.Matches(432, 7, 433, 8, true) && !original.Matches(432, 7, 432, 9, true)
            && !original.Matches(432, 7, 432, 8, false), "A receiver needs a known current owner, UI thread and parent");
        inputs.RecordWindowEvent(a, child, 119, "f8", true, true, () => Post("stale"), current: Current);
        original.Observe(0x8001, 22, 0, 0);
        original.Observe(0x8001, 11, -4, 0);
        check(Current(), "A sibling or client object notification is not a window destruction");
        original.Observe(0x8001, 11, 0, 0);
        start = events.Count;
        check(!Current() && inputs.RecordWindowEvent(a, child, 119, "f8", true, true, () => Post("replacement")),
            "A replacement at the same HWND is not a repeat of the old press");
        check(inputs.WindowKeyUp(a, target, 119, default), "Release the valid replacement first");
        refuses(() => inputs.WindowKeyUp(a, target, 119, default), "WINDOW_CHANGED");
        check(events.Skip(start).SequenceEqual(["replacement"]) && inputs.Get(a).Length == 0,
            "The previous incarnation cannot send any up to the replacement");
        foreach (var handle in new nint[] { 72, 11 })
        {
            var moved = new RecipientLifetime(72, 11, 432, 7, 8);
            inputs.RecordWindowEvent(a, child, 119, "f8", true, true, () => Post("stale"),
                current: () => moved.Matches(432, 7, 432, 8, true));
            moved.Observe(handle == 72 ? 0x8001u : 0x800Fu, handle, 0, 0);
            check(inputs.Release(a, default).Length == 0 && inputs.Get(a).Length == 0 && events.Last() == "replacement",
                "Destroyed root and reparented child are never released even after returning to the same numeric parent");
        }
        inputs.RecordWindowEvent(a, child with { Instance = new object() }, 119, "f8", true, true, () => Post("stale"));
        refuses(() => inputs.WindowKeyUp(a, target, 119, default), "WINDOW_CHANGED");
        check(events.Last() == "replacement" && inputs.Get(a).Length == 0, "A new window state is not the original instance");

        Key(a, 119, "f8");
        inputs.RecordWindowEvent(a, child, 119, "left", false, true, () => Post("mouse"));
        refuses(() => inputs.WindowKeyUp(a, target, 119, default), "INPUT_NOT_HELD");
        inputs.RecordWindowEvent(b, child, 119, "f8", true, true, () => Post("peer up"));
        inputs.RecordWindowEvent(a, child, 119, "f8", true, true, () => Post("owner up"));
        start = events.Count;
        try { inputs.WindowKeyUp(a, target, 119, new CancellationToken(true)); throw new Exception("Expected cancelled up"); }
        catch (OperationCanceledException) { check(events.Count == start && inputs.Get(a).Length == 3, "Cancelled up retains its watch"); }
        check(inputs.WindowKeyUp(a, target, 119, default) && events.Last() == "owner up" && inputs.Get(a).Length == 2
            && inputs.Get(b).Length == 1, "A window key is independent of a system key, a button, and another connection");
        check(inputs.Release(a, default).Length == 2 && inputs.Release(b, default).Length == 1
            && events.Skip(start).SequenceEqual(["owner up", "mouse", "119:up", "peer up"]), "Reverse cleanup remains connection-local");

        // Cross-window receipt order is not dispatch order: observe the actual release callbacks.
        var sibling = new HeldInputs.Target("app", 73, 21);
        bool Mouse(Guid owner, HeldInputs.Target site, string label, Func<bool>? current = null) =>
            inputs.RecordWindowEvent(owner, site, 1, "left", false, true, () => Post(label), current: current);
        start = events.Count;
        check(Mouse(a, child, "main left") && Mouse(b, child, "peer left"), "A window button is local to each connection");
        inputs.RecordWindowEvent(a, child, 120, "f9", true, true, () => Post("main f9"));
        check(Mouse(a, sibling, "other left"), "The other window may hold the same button");
        inputs.RecordWindowEvent(a, sibling, 4, "middle", false, true, () => Post("gone"), current: () => false);
        check(inputs.Release(a, default).Length == 3 && inputs.Release(a, default).Length == 0
            && events.Skip(start).SequenceEqual(["other left", "main f9", "main left"]) && inputs.Get(b).Length == 1,
            "Ignore an invalid capture and dispatch the remaining cross-window releases in reverse order, once");
        foreach (var occupied in new[] { true, false })
        {
            using var queue = new SemaphoreSlim(occupied ? 0 : 1, 1);
            start = events.Count;
            Mouse(a, child, "left");
            inputs.RecordWindowEvent(a, child, 120, "f9", true, true, () => Post("f9"));
            inputs.RecordWindowEvent(a, sibling, 4, "middle", false, true, () => Post("middle"));
            inputs.ReleaseOnDisconnect(a, queue, occupied ? 0 : 1000, OnDesktop).GetAwaiter().GetResult();
            check(events.Skip(start).SequenceEqual(occupied ? Array.Empty<string>() : ["middle", "f9", "left"])
                && inputs.Get(a).Length == 0 && inputs.Get(b).Length == 1 && inputs.Release(a, default).Length == 0,
                "Mixed disconnect respects the deadline, including expiry before dispatch, and leaves the peer untouched");
        }
        check(inputs.Release(b, default).Length == 1 && events.Last() == "peer left", "The peer keeps its own button");

        start = events.Count;
        check(Mouse(a, child, "original left"), "Capture the original recipient");
        refuses(() => inputs.WindowButtonUp(b, target, 1, default), "INPUT_NOT_HELD");
        refuses(() => inputs.WindowButtonUp(a, sibling, 1, default), "INPUT_NOT_HELD");
        refuses(() => inputs.WindowButtonUp(a, target, 2, default), "INPUT_NOT_HELD");
        try { inputs.WindowButtonUp(a, target, 1, new CancellationToken(true)); throw new Exception("Expected cancelled up"); }
        catch (OperationCanceledException) { check(events.Count == start && inputs.Get(a).Length == 1, "Cancellation keeps the original capture"); }
        check(inputs.WindowButtonUp(a, target, 1, default), "Explicit mouse up reaches the captured control");
        refuses(() => inputs.WindowButtonUp(a, target, 1, default), "INPUT_NOT_HELD");
        check(inputs.Release(a, default).Length == 0 && events.Skip(start).SequenceEqual(["original left"]),
            "Only the owner delivers one matching up; neither duplicate nor cleanup re-sends it");
        Mouse(a, child, "stale", () => false);
        refuses(() => inputs.WindowButtonUp(a, target, 1, default), "WINDOW_CHANGED");
        Mouse(a, child with { Instance = new object() }, "replaced");
        refuses(() => inputs.WindowButtonUp(a, target, 1, default), "WINDOW_CHANGED");
        check(inputs.Get(a).Length == 0 && events.Last() == "original left", "Retire changed mouse recipients without retargeting");

        Key(a, 87, "w");
        Key(b, 68, "d");
        var beforeRelease = events.Count;
        inputs.Up(a, "app", 72, "w", true);
        check(inputs.Get(b).Length == 1 && events.Skip(beforeRelease).SequenceEqual(["87:up"]),
            "One connection can release W while another holds D");
        inputs.Up(b, "app", 72, "d", true);
        using (var cancelled = new CancellationTokenSource())
        {
            cancelled.Cancel();
            try { Key(a, 87, "w", cancelled.Token); throw new Exception("Expected cancelled down"); }
            catch (OperationCanceledException) { check(inputs.Get(a).Length == 0, "Cancelled down never dispatches"); }
        }
        Key(a, 87, "w");
        blocked = true;
        refuses(() => inputs.Release(a, default), "INPUT_CLEANUP_FAILED");
        check(inputs.Get(a).Length == 1, "A refused release stays recorded for disconnect fallback");
        blocked = false;
        // Another source releases W and presses D at the same receiver.
        Receive(new() { Type = 1, Data = new() { Keyboard = new() { Key = 87, Flags = 2 } } });
        Receive(new() { Type = 1, Data = new() { Keyboard = new() { Key = 68 } } });
        described = JsonSerializer.SerializeToElement(inputs.Get(a), WireJson.Options);
        check(described.GetArrayLength() == 1 && described[0].GetProperty("key").GetString() == "w",
            "The reminder still reports only the helper's W down");
        var count = events.Count;
        using var desktopQueue = new SemaphoreSlim(1, 1);
        inputs.ReleaseOnDisconnect(a, desktopQueue, 1000, OnDesktop).GetAwaiter().GetResult();
        check(inputs.Get(a).Length == 0 && events.Skip(count).SequenceEqual(["87:up"]),
            "Disconnect retries the helper's W release and leaves D alone");

        Key(b, 68, "d");
        foreach (var occupied in new[] { false, true })
        {
            Key(a, 87, "w");
            if (occupied) desktopQueue.Wait();
            retired.Clear();
            inputs.RecordWindowEvent(a, child, 119, "f8", true, true, () => throw new NativeFailure("WINDOW_CHANGED", "gone"), forgotten: retired.Add);
            blocked = !occupied;
            inputs.ReleaseOnDisconnect(a, desktopQueue, occupied ? 0 : 1000, OnDesktop).GetAwaiter().GetResult();
            check(retired.SequenceEqual([false]), "Failed and expired disconnect retire receiver watches");
            blocked = false;
            check(inputs.Get(a).Length == 0 && inputs.Get(b).Length == 1,
                "Refused or expired disconnect cleanup drops only the disconnected owner's records");
            if (occupied) desktopQueue.Release();
        }
        check(Key(b, 87, "w"), "The remaining connection can use W after disconnect cleanup fails");
        inputs.Release(b, default);
    }
}
