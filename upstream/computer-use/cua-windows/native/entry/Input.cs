// Global key and pointer injection requires an explicitly foregrounded target.
using System.Runtime.InteropServices;
using DeepSeek.Cua.Protocol;
using Forms = System.Windows.Forms;

namespace DeepSeek.Cua.Windows;

internal readonly record struct ResolvedKey(Forms.Keys Key, bool Extended, Forms.Keys[] Modifiers);

internal static class Input
{
    private static Forms.Keys Modifier(string name) => name switch
    {
        "shift" => Forms.Keys.ShiftKey, "ctrl" => Forms.Keys.ControlKey, "alt" => Forms.Keys.Menu, "win" => Forms.Keys.LWin,
        "fn" => throw new NativeFailure("UNSUPPORTED", "Fn is typically handled by keyboard firmware rather than exposed as a distinct key in the Windows input layer"),
        _ => throw new NativeFailure("INVALID_ARGUMENT", "Unknown key modifier"),
    };
    private static Win32.Input Keyboard(Forms.Keys key, ushort scan = 0, uint flags = 0) => new()
    { Type = 1, Data = new() { Keyboard = new() { Key = (ushort)key, Scan = scan, Flags = flags, Extra = DesktopActivity.AgentInputTag } } };
    private static Win32.Input Mouse(uint flags, int x = 0, int y = 0, uint data = 0) => new()
    { Type = 0, Data = new() { Mouse = new() { X = x, Y = y, Data = data, Flags = flags, Extra = DesktopActivity.AgentInputTag } } };

    private static NativeFailure Blocked() => new("INPUT_BLOCKED",
        "Windows did not dispatch all input; privileges or user input may have intervened. Observe before retrying");

    internal static void Send(Win32.Input input)
    {
        if (Win32.SendInput(1, [input], Marshal.SizeOf<Win32.Input>()) != 1) throw Blocked();
    }

    private static void Send(RequestContext context, WindowState window, params Win32.Input[] events) =>
        SendSequence(events, context, window);

    private static void SendSequence(Win32.Input[] events, RequestContext context, WindowState window,
        Action<int>? partial = null)
    {
        var dispatched = Win32.SendInput((uint)events.Length, events, Marshal.SizeOf<Win32.Input>());
        // Each batch contains only keyboard or only pointer events, even if Windows accepts just a prefix.
        if (dispatched > 0) context.Posted(window, events[0].Type == 1);
        if (dispatched == events.Length) return;
        partial?.Invoke((int)dispatched);
        throw Blocked();
    }

    private static void Release(RequestContext context, WindowState window, Win32.Input input)
    {
        if (Win32.SendInput(1, [input], Marshal.SizeOf<Win32.Input>()) == 1) context.Posted(window, input.Type == 1);
    }

    private static Forms.Keys[] ModifierKeys(IEnumerable<string> modifiers)
        => modifiers.Select(KeyChord.NormalizeModifier).Select(Modifier).Distinct().ToArray();

    private static void WithModifiers(IEnumerable<Forms.Keys> modifiers, RequestContext context, WindowState window, Action action)
    {
        var keys = modifiers.Distinct().ToArray();
        var attempted = new List<Forms.Keys>();
        try
        {
            foreach (var key in keys)
            {
                context.Check();
                context.HeldInputs.RequireAvailable((ushort)key);
                Send(context, window, Keyboard(key, flags: key == Forms.Keys.LWin ? 1u : 0));
                attempted.Add(key);
            }
            action();
        }
        finally { foreach (var key in attempted.AsEnumerable().Reverse()) Release(context, window, Keyboard(key, flags: 2u | (key == Forms.Keys.LWin ? 1u : 0))); }
    }

    private static nint KeyboardLayout(nint window) => Win32.GetKeyboardLayout(Win32.GetWindowThreadProcessId(window, out _));

    private static ResolvedKey ResolveKey(string name, nint layout, bool includeModifiers = false)
    {
        var key = name.ToLowerInvariant();
        if (includeModifiers && key is ("shift" or "ctrl" or "control" or "alt" or "win" or "fn"))
            return new ResolvedKey(Modifier(KeyChord.NormalizeModifier(key)), key == "win", []);
        if (key.StartsWith("kp_", StringComparison.Ordinal))
        {
            var keypad = key[3..];
            if (keypad.Length == 1 && char.IsAsciiDigit(keypad[0]))
                return new ResolvedKey((Forms.Keys)((int)Forms.Keys.NumPad0 + keypad[0] - '0'), false, []);
            return keypad switch
            {
                "enter" => new ResolvedKey(Forms.Keys.Enter, true, []),
                "add" or "plus" => new ResolvedKey(Forms.Keys.Add, false, []),
                "subtract" or "minus" => new ResolvedKey(Forms.Keys.Subtract, false, []),
                "multiply" => new ResolvedKey(Forms.Keys.Multiply, false, []),
                "divide" => new ResolvedKey(Forms.Keys.Divide, true, []),
                "decimal" or "period" => new ResolvedKey(Forms.Keys.Decimal, false, []),
                _ => throw new NativeFailure("UNSUPPORTED", "Unknown numeric-keypad key"),
            };
        }
        if (key.Length > 1 && key[0] == 'f' && int.TryParse(key[1..], out var function) && function is >= 1 and <= 24)
            return new ResolvedKey((Forms.Keys)((int)Forms.Keys.F1 + function - 1), false, []);
        Forms.Keys named = key switch
        {
            "enter" or "return" => Forms.Keys.Enter,
            "tab" => Forms.Keys.Tab,
            "escape" or "esc" => Forms.Keys.Escape,
            "backspace" => Forms.Keys.Back,
            "delete" or "forwarddelete" => Forms.Keys.Delete,
            "insert" => Forms.Keys.Insert,
            "home" => Forms.Keys.Home,
            "end" => Forms.Keys.End,
            "pageup" => Forms.Keys.PageUp,
            "pagedown" => Forms.Keys.PageDown,
            "left" or "arrowleft" => Forms.Keys.Left,
            "up" or "arrowup" => Forms.Keys.Up,
            "right" or "arrowright" => Forms.Keys.Right,
            "down" or "arrowdown" => Forms.Keys.Down,
            "space" => Forms.Keys.Space,
            "capslock" => Forms.Keys.CapsLock,
            "numlock" => Forms.Keys.NumLock,
            "scrolllock" => Forms.Keys.Scroll,
            "printscreen" => Forms.Keys.PrintScreen,
            _ => Forms.Keys.None,
        };
        if (named != Forms.Keys.None)
        {
            var code = (int)named;
            return new ResolvedKey(named, code is >= 0x21 and <= 0x2E || named == Forms.Keys.NumLock, []);
        }
        var character = key == "plus" ? '+' : name.Length == 1 ? char.IsAsciiLetter(name[0]) ? char.ToLowerInvariant(name[0]) : name[0] : '\0';
        if (character == '\0') throw new NativeFailure("UNSUPPORTED", "Unknown key name; use typeText for text input");
        var mapped = Win32.VkKeyScanEx(character, layout);
        if (mapped == -1) throw new NativeFailure("UNSUPPORTED", "This character has no key in the target keyboard layout; use typeText");
        var modifiers = new List<Forms.Keys>();
        if ((mapped & 0x100) != 0) modifiers.Add(Forms.Keys.ShiftKey);
        if ((mapped & 0x200) != 0) modifiers.Add(Forms.Keys.ControlKey);
        if ((mapped & 0x400) != 0) modifiers.Add(Forms.Keys.Menu);
        return new ResolvedKey((Forms.Keys)(mapped & 0xFF), false, modifiers.ToArray());
    }

    private static ResolvedKey ResolveChord(string name, string[] modifiers, nint layout)
    {
        var held = KeyChord.ModifiersForPress(name, modifiers).Select(Modifier);
        var key = ResolveKey(name, layout);
        return key with { Modifiers = held.Concat(key.Modifiers).Distinct().ToArray() };
    }

    internal static string HoldKeyName(string name) => name.ToLowerInvariant() switch
    {
        "control" => "ctrl",
        "return" => "enter",
        "esc" => "escape",
        "forwarddelete" => "delete",
        "arrowleft" => "left", "arrowright" => "right", "arrowup" => "up", "arrowdown" => "down",
        "kp_plus" => "kp_add", "kp_minus" => "kp_subtract", "kp_period" => "kp_decimal",
        var key => key,
    };

    // Bit 24 is part of the identity. Resolve it once, before checking for conflicts, and reuse
    // that exact encoding for both posts, including a later release after a layout change.
    private readonly record struct WindowStroke(Forms.Keys Key, bool Extended, uint Scan)
    {
        internal (Forms.Keys Key, bool Extended) Identity => (Key, Extended);
        internal static WindowStroke Resolve(Forms.Keys key, bool extended, nint layout)
        {
            var scan = Win32.MapVirtualKeyEx(key, 4, layout);
            return new(key, extended || (scan & 0xFF00) == 0xE000, scan & 0xFF);
        }
    }

    private static void UpdateKeyboardState(byte[] state, Forms.Keys key, bool down)
    {
        ReadOnlySpan<Forms.Keys> codes = key switch
        {
            Forms.Keys.ShiftKey => [Forms.Keys.ShiftKey, Forms.Keys.LShiftKey],
            Forms.Keys.ControlKey => [Forms.Keys.ControlKey, Forms.Keys.LControlKey],
            Forms.Keys.Menu => [Forms.Keys.Menu, Forms.Keys.LMenu],
            _ => [key],
        };
        foreach (var code in codes)
            state[(int)code] = (byte)(down ? state[(int)code] | 0x80 : state[(int)code] & 0x7F);
    }

    // Each Resolve method of the keyboard validates one operation and sends nothing. It returns the step that sends
    // the keys, which the caller runs on the same dispatcher.

    internal static Func<Task<bool>> ResolveWindowKeyEvent(Guid connection, string handle, WindowState window, string name, bool down,
        RequestContext context, StaDispatcher observation)
    {
        var layout = KeyboardLayout(window.Handle);
        var key = ResolveKey(name, layout, includeModifiers: true);
        var stroke = WindowStroke.Resolve(key.Key, key.Extended, layout);
        if (key.Modifiers.Length != 0)
            throw new NativeFailure("UNSUPPORTED", "This key requires modifiers in the target keyboard layout; send each modifier and the base key separately");
        var ledger = context.HeldInputs;
        var cancellation = context.Cancellation;
        if (!down) return async () =>
        {
            // Give the independent message pump a turn before acquiring the ledger or attaching input.
            await observation.Invoke(() => { }, cancellation);
            return await context.Sta.Invoke(_ =>
            {
                var posted = ledger.WindowKeyUp(connection, new(handle, window.Id, Instance: window),
                    (ushort)key.Key, cancellation, stroke.Extended);
                if (posted) context.Posted(window, keyboard: true);
                return posted;
            }, cancellation);
        };
        return async () =>
        {
            var recipient = await context.Sta.Invoke(_ => WindowInputRecipient(window, context), cancellation);
            RecipientWatch? watch = null;
            var retained = false;
            try
            {
                // Register outside AttachThreadInput. Keep ownership visible to finally even if cancellation
                // wins the post-work check after creating the watch or recording the press.
                await observation.Invoke(() => watch = new RecipientWatch(observation, window, recipient), cancellation);
                return await context.Sta.Invoke(_ =>
                {
                    if (SendWindowKeyEvents(window, [(stroke, true)], cancellation, recipient, watch!, context: context) == 0) return false;
                    retained = ledger.RecordWindowEvent(connection, new(handle, window.Id, recipient, window), (ushort)key.Key,
                        HoldKeyName(name), true, true,
                        token => SendWindowKeyEvents(window, [(stroke, false)], token, recipient, watch!) != 0,
                        stillPressed =>
                        {
                            watch!.Dispose();
                            if (!stillPressed) window.PressedKeys.Remove(stroke.Identity);
                        }, watch!.Current, stroke.Extended);
                    return true;
                }, cancellation);
            }
            finally { if (!retained) watch?.Dispose(); }
        };
    }

    internal static Func<Task> ResolvePressWindowKey(WindowState window, string name, string[] modifiers, RequestContext context)
    {
        var layout = KeyboardLayout(window.Handle);
        var key = ResolveChord(name, modifiers, layout);
        return ResolvePressWindowVk(window, key.Key, key.Extended, key.Modifiers, context, layout);
    }

    internal static Func<Task> ResolvePasteChord(WindowState window, Forms.Keys key, bool extended, Forms.Keys[] modifiers, RequestContext context) =>
        ResolvePressWindowVk(window, key, extended, modifiers, context, KeyboardLayout(window.Handle));

    private static Func<Task> ResolvePressWindowVk(WindowState window, Forms.Keys key, bool extended, Forms.Keys[] modifiers, RequestContext context, nint layout)
    {
        var keys = modifiers.Distinct()
            .Select(modifier => WindowStroke.Resolve(modifier, modifier == Forms.Keys.LWin, layout))
            .Append(WindowStroke.Resolve(key, extended, layout)).ToArray();
        foreach (var item in keys)
            if (window.PressedKeys.Contains(item.Identity))
                throw new NativeFailure("INPUT_BUSY", "This key or button is already held; release it before a complete action uses it");
        var events = keys.Select(item => (item, Down: true))
            .Concat(keys.Reverse().Select(item => (item, Down: false))).ToArray();
        return async () =>
        {
            var recipient = await context.Sta.Invoke(_ => WindowInputRecipient(window, context), context.Cancellation);
            using var watch = await context.Watch(window, recipient);
            await context.Sta.Invoke(_ => SendWindowKeyEvents(window, events, context.Cancellation, recipient, watch, context.Dispatch, context),
                context.Cancellation);
        };
    }

    private static T WithWindowInputThread<T>(WindowState window, CancellationToken cancellation, Func<uint, nint, T> action, nint savedRecipient = 0)
    {
        var targetThread = Win32.GetWindowThreadProcessId(savedRecipient == 0 ? window.Handle : savedRecipient, out _);
        if (targetThread == 0)
            throw new NativeFailure("WINDOW_CHANGED", "The selected window is no longer available; read fresh application state");
        cancellation.ThrowIfCancellationRequested();
        var thread = Win32.GetCurrentThreadId();
        if (!Win32.AttachThreadInput(thread, targetThread, true))
            throw new NativeFailure("UNSUPPORTED", $"Windows could not attach to the target UI thread (Win32 error {Marshal.GetLastWin32Error()}). Possible causes include UWP restrictions, an inactive or different desktop, or a missing input queue");
        try
        {
            if (savedRecipient != 0) return action(targetThread, savedRecipient);
            // Preserve focus already held by the window or one of its child controls; SetFocus may fail for minimized windows,
            // in which case InputFocus.ResolveRecipient falls back to the top-level window handle.
            nint ReadFocused()
            {
                var info = new Win32.GuiThreadInfo { Size = (uint)Marshal.SizeOf<Win32.GuiThreadInfo>() };
                return Win32.GetGUIThreadInfo(targetThread, ref info) ? info.Focus : 0;
            }
            var recipient = InputFocus.ResolveRecipient(window.Handle, ReadFocused, Win32.IsChild, handle => Win32.SetFocus(handle));
            return action(targetThread, recipient);
        }
        finally
        {
            Win32.AttachThreadInput(thread, targetThread, false);
        }
    }

    private static nint WindowInputRecipient(WindowState window, RequestContext context)
        => WithWindowInputThread(window, context.Cancellation, (_, recipient) => recipient);

    // For a single event, return the control that accepted the post, or zero if nothing was queued.
    private static nint SendWindowKeyEvents(WindowState window, (WindowStroke Stroke, bool Down)[] events,
        CancellationToken cancellation, nint savedRecipient, RecipientWatch watch, WindowDispatch? dispatch = null,
        RequestContext? context = null)
    {
        if (!watch.Current()) throw RecipientWatch.Changed();
        return WithWindowInputThread(window, cancellation, (_, recipient) =>
        {
            var state = new byte[256];
            if (!Win32.GetKeyboardState(state))
                throw new NativeFailure("INPUT_UNAVAILABLE", $"Windows could not read the attached keyboard state (Win32 error {Marshal.GetLastWin32Error()})");
            foreach (var pressed in window.PressedKeys) UpdateKeyboardState(state, pressed.Key, down: true);
            var next = new byte[state.Length];
            bool Post(WindowStroke key, bool down, bool cleanup = false)
            {
                // Win32 has only one state byte per VK, even when both Enter identities are down.
                // Win32 requires setting the attached state before posting. Commit it only on success;
                // otherwise a later cleanup up can expose a key whose down was refused.
                state.CopyTo(next, 0);
                UpdateKeyboardState(next, key.Key, down || window.PressedKeys.Contains((key.Key, !key.Extended)));
                var parameter = 1u | (key.Scan << 16);
                if (key.Extended) parameter |= 1u << 24;
                if (!down) parameter |= (1u << 30) | (1u << 31);
                var message = down ? 0x0100u : 0x0101u;

                if (!cleanup) cancellation.ThrowIfCancellationRequested();
                if (!watch.Current()) throw RecipientWatch.Changed();
                Win32.SetKeyboardState(next);
                if (!Win32.PostMessage(recipient, message, (nuint)(int)key.Key, unchecked((nint)(int)parameter)))
                {
                    Win32.SetKeyboardState(state);
                    if (!watch.Current()) throw RecipientWatch.Changed();
                    return false;
                }
                (state, next) = (next, state);
                context?.Posted(window, keyboard: true);

                // Unlike system generated message or SendInput, application posted message doesn't carry a snapshot of keyboard state.
                // SendMessage invokes target WndProc directly and behaves differently. The best thing we can do is to wait for some time for target window to process the message.

                // TODO: refactor
                // If we use a persistant thread attached to the input queue, we can return immediately because the keyboard state is held.
                Thread.Sleep(WindowMessageHoldMs);

                return true;
            }

            if (dispatch == null)
            {
                var (stroke, down) = events.Single();
                if (!Post(stroke, down)) return 0;
                if (down) window.PressedKeys.Add(stroke.Identity); // held releases retire via the ledger
                return recipient;
            }

            // The accepted downs form a prefix; each accepted up consumes its last entry.
            var owed = 0;
            try
            {
                foreach (var (key, down) in events)
                {
                    if (!Post(key, down)) throw new NativeFailure("INPUT_BLOCKED", "Windows refused a keyboard message.");
                    dispatch.Posted = true;
                    owed += down ? 1 : -1;
                }
                return recipient;
            }
            finally
            {
                while (owed > 0)
                {
                    try { if (!Post(events[--owed].Stroke, false, cleanup: true)) dispatch.CleanupFailed = true; }
                    catch (NativeFailure) { dispatch.CleanupFailed = true; }
                }
            }
        }, savedRecipient);
    }

    // System keys reach whichever window is in front, so each sending step checks the foreground again when it runs.
    internal static Func<bool> ResolveKeyDown(Guid connection, AppState app, WindowState window, string name, RequestContext context)
    {
        Windows.RequireForeground(app, window, context);
        var key = ResolveKey(name, KeyboardLayout(Win32.GetForegroundWindow()), includeModifiers: true);
        if (key.Modifiers.Length != 0)
            throw new NativeFailure("UNSUPPORTED", "This key requires modifiers in the target keyboard layout; send each modifier and the base key separately");
        var flags = key.Extended ? 1u : 0;
        context.HeldInputs.RequireDownAvailable(connection, new(app.Handle, window.Id), (ushort)key.Key, name);
        return () =>
        {
            Windows.RequireForeground(app, window, context);
            context.Check();
            return context.HeldInputs.Down(connection, new(app.Handle, window.Id),
                (ushort)key.Key, name, Keyboard(key.Key, flags: flags), Keyboard(key.Key, flags: flags | 2), context.Cancellation);
        };
    }

    internal static Action ResolvePress(AppState app, WindowState window, string key, string[] modifiers, RequestContext context)
    {
        Windows.RequireForeground(app, window, context);
        var resolved = ResolveChord(key, modifiers, KeyboardLayout(Win32.GetForegroundWindow()));
        return () =>
        {
            context.Check();
            WithModifiers(resolved.Modifiers, context, window, () =>
            {
                Windows.RequireForeground(app, window, context);
                context.HeldInputs.RequireAvailable((ushort)resolved.Key);
                var flags = resolved.Extended ? 1u : 0;
                SendSequence([Keyboard(resolved.Key, flags: flags), Keyboard(resolved.Key, flags: flags | 2)], context, window,
                    accepted => { if (accepted == 1) Release(context, window, Keyboard(resolved.Key, flags: flags | 2)); });
            });
        };
    }

    // Characters go to the selected window, which need not be in front. Only queued characters count as input.
    internal static Func<Task> ResolveType(AppState app, WindowState window, string text, RequestContext context, Action posted)
    {
        if (text.Contains('\0')) throw new NativeFailure("INVALID_ARGUMENT", "Text input cannot contain NUL");
        window.RequireCurrent(app, context);
        return async () =>
        {
            if (text.Length == 0) return;
            var recipient = await context.Sta.Invoke(_ => WindowInputRecipient(window, context), context.Cancellation);
            using var watch = await context.Watch(window, recipient);
            foreach (var character in text)
            {
                context.Check();
                if (!watch.Current()) throw RecipientWatch.Changed();
                if (!Win32.PostMessage(recipient, 0x0102u, (nuint)(ushort)character, (nint)1))
                {
                    var error = Marshal.GetLastWin32Error();
                    InputFocus.RequirePosted(false, watch.Current, error);
                }
                context.Dispatch.Posted = true;
                posted();
                context.Check();
                if (context.Config.TextEventIntervalMs > 0)
                    await Task.Delay(TimeSpan.FromMilliseconds(context.Config.TextEventIntervalMs * 2), context.Cancellation);
            }
        };
    }

    private static Win32.Input Move(Win32.Point point)
    {
        int left = Win32.GetSystemMetrics(Win32.SM_XVIRTUALSCREEN), top = Win32.GetSystemMetrics(Win32.SM_YVIRTUALSCREEN);
        int width = Win32.GetSystemMetrics(Win32.SM_CXVIRTUALSCREEN), height = Win32.GetSystemMetrics(Win32.SM_CYVIRTUALSCREEN);
        if (width <= 1 || height <= 1) throw new NativeFailure("SESSION_LOCKED", "The virtual desktop has no usable bounds");
        return Mouse(Win32.MOUSEEVENTF_ABSOLUTE | Win32.MOUSEEVENTF_VIRTUALDESK | Win32.MOUSEEVENTF_MOVE,
            (int)Math.Round((point.X - left) * 65535d / (width - 1)), (int)Math.Round((point.Y - top) * 65535d / (height - 1)));
    }

    private static (ushort Control, uint Down, uint Up) Button(string button) => button switch
    {
        "left" => (1, Win32.MOUSEEVENTF_LEFTDOWN, Win32.MOUSEEVENTF_LEFTUP),
        "right" => (2, Win32.MOUSEEVENTF_RIGHTDOWN, Win32.MOUSEEVENTF_RIGHTUP),
        "middle" => (4, Win32.MOUSEEVENTF_MIDDLEDOWN, Win32.MOUSEEVENTF_MIDDLEUP),
        _ => throw new NativeFailure("INVALID_ARGUMENT", "Unknown mouse button"),
    };

    private static void Hit(AppState app, WindowState window, Win32.Point point, RequestContext context)
    {
        Windows.RequireForeground(app, window, context);
        if (Win32.GetAncestor(Win32.WindowFromPoint(point), Win32.GA_ROOT) != window.Handle)
            throw new NativeFailure("WINDOW_OBSCURED", "Another window covers the target coordinate; restore or raise the selected window and observe again");
    }

    private static (uint Mask, uint Down, uint Up, uint DoubleClick) WindowMouseButton(string button) => button switch
    {
        "left" => (Win32.MK_LBUTTON, 0x0201, 0x0202, 0x0203),
        "right" => (Win32.MK_RBUTTON, 0x0204, 0x0205, 0x0206),
        "middle" => (Win32.MK_MBUTTON, 0x0207, 0x0208, 0x0209),
        _ => throw new NativeFailure("INVALID_ARGUMENT", "Unknown mouse button"),
    };

    private static Win32.Point MouseClientPoint(nint recipient, Win32.Point screen)
    {
        if (!Win32.ScreenToClient(recipient, ref screen))
            throw new NativeFailure("WINDOW_CHANGED", "The mouse recipient coordinates are unavailable; read fresh application state");
        return screen;
    }

    private static nint MouseRecipient(WindowState window, Win32.Point screen, RequestContext context)
    {
        var recipient = window.Handle;
        while (true)
        {
            context.Check();
            var point = MouseClientPoint(recipient, screen);
            var child = Win32.ChildWindowFromPointEx(recipient, point,
                Win32.CWP_SKIPINVISIBLE | Win32.CWP_SKIPDISABLED | Win32.CWP_SKIPTRANSPARENT);
            if (child == 0)
                throw new NativeFailure("UNSUPPORTED", "Background mouse input requires a point inside the window client area");
            if (child == recipient) return recipient;
            recipient = child;
        }
    }

    private const int WindowMessageHoldMs = 50;

    // The position that a mouse message posted to the recipient carries for a screen point.
    private static Win32.Point WindowMousePoint(WindowState window, nint recipient, Win32.Point screen)
    {
        if (!Win32.IsWindow(recipient) || recipient != window.Handle && !Win32.IsChild(window.Handle, recipient))
            throw new NativeFailure("WINDOW_CHANGED", "The remembered mouse recipient is no longer part of the selected window; read fresh application state");
        var point = MouseClientPoint(recipient, screen);
        var dpi = Win32.GetDpiForWindow(recipient);
        if (dpi == 0) throw new NativeFailure("WINDOW_CHANGED", "The mouse recipient is no longer available; read fresh application state");
        var monitorDpi = Win32.MonitorDpi(recipient);
        if (monitorDpi == 0) throw new NativeFailure("WINDOW_CHANGED", "The mouse recipient's display DPI is unavailable; read fresh application state");
        // ScreenToClient reports physical pixels while posted messages use the recipient's units.
        point = point.AtDpi(monitorDpi, dpi);
        if (point.X is < short.MinValue or > short.MaxValue || point.Y is < short.MinValue or > short.MaxValue)
            throw new NativeFailure("INVALID_ARGUMENT", "The mouse position exceeds the window message coordinate range");
        return point;
    }

    private static bool PostWindowMouse(WindowState window, nint recipient, uint message, uint buttons,
        Win32.Point screen, int delayMs, RequestContext? context, Action? pressedDown = null, RecipientWatch? watch = null)
    {
        context?.Check();
        var point = WindowMousePoint(window, recipient, screen);
        var parameter = unchecked((nint)((point.Y << 16) | (point.X & 0xFFFF)));
        var flags = buttons;
        if (window.PressedKeys.Contains((Forms.Keys.ShiftKey, false))) flags |= Win32.MK_SHIFT;
        if (window.PressedKeys.Contains((Forms.Keys.ControlKey, false))) flags |= Win32.MK_CONTROL;
        var thread = Win32.GetCurrentThreadId();
        uint attachedThread = 0;
        if (window.PressedKeys.Count != 0)
        {
            var targetThread = Win32.GetWindowThreadProcessId(recipient, out _);
            if (targetThread == 0)
                throw new NativeFailure("WINDOW_CHANGED", "The mouse recipient is no longer available; read fresh application state");
            if (!Win32.AttachThreadInput(thread, targetThread, true))
                throw new NativeFailure("UNSUPPORTED", $"Windows could not attach to the target UI thread (Win32 error {Marshal.GetLastWin32Error()}). Possible causes include UWP restrictions, an inactive or different desktop, or a missing input queue");
            attachedThread = targetThread;
        }
        try
        {
            if (attachedThread != 0)
            {
                var state = new byte[256];
                if (!Win32.GetKeyboardState(state))
                    throw new NativeFailure("INPUT_UNAVAILABLE", $"Windows could not read the attached keyboard state (Win32 error {Marshal.GetLastWin32Error()})");
                foreach (var pressed in window.PressedKeys) UpdateKeyboardState(state, pressed.Key, down: true);
                // DO NOT set the mouse button state in SetKeyboardState. This can cause VSCode to hang.
                Win32.SetKeyboardState(state);
            }

            var posted = Win32.PostMessage(recipient, message, flags, parameter);
            // A live refusal retains any existing hold. A recipient lost during the post
            // is a target change, so the owning ledger retires that release instead.
            if (!posted && watch?.Current() == false) throw RecipientWatch.Changed();
            if (posted)
            {
                context?.Posted(window, keyboard: false);
                pressedDown?.Invoke();
            }
            var settle = attachedThread != 0 ? Math.Max(delayMs, WindowMessageHoldMs) : delayMs;

            // Unlike system generated message or SendInput, application posted message doesn't carry a snapshot of keyboard state.
            // SendMessage invokes target WndProc directly and behaves differently. The best thing we can do is to wait for some time for target window to process the message.

            // TODO: refactor
            // If we use a persistant thread attached to the input queue, we can return immediately because the keyboard state is held.
            if (settle > 0) Thread.Sleep(settle);
            return posted;
        }
        finally
        {
            if (attachedThread != 0) Win32.AttachThreadInput(thread, attachedThread, false);
        }
    }

    // A release is resolved only by the owning connection, never by hit testing the current point.
    internal static Func<Task<bool>> ResolveToggleWindowMouse(Guid connection, AppState app, WindowState window, string button,
        bool down, RequestContext context, StaDispatcher observation)
    {
        var control = Button(button).Control;
        var ledger = context.HeldInputs;
        var cancellation = context.Cancellation;
        if (!down) return async () =>
        {
            await observation.Invoke(() => { }, cancellation);
            return await context.Sta.Invoke(_ =>
            {
                var posted = ledger.WindowButtonUp(connection, new(app.Handle, window.Id, Instance: window), control, cancellation);
                if (posted) context.Posted(window, keyboard: false);
                return posted;
            }, cancellation);
        };
        var messages = WindowMouseButton(button);
        var geometry = window.Geometry(app, context);
        if (window.MousePosition is not { } position)
        {
            var cursor = CursorPosition();
            position = new Win32.Point { X = cursor.X - geometry.Pixels.Left, Y = cursor.Y - geometry.Pixels.Top };
        }
        var screen = WindowState.Point(geometry, position.X, position.Y);
        var capture = window.MouseCapture;
        var recipient = capture?.Recipient ?? MouseRecipient(window, screen, context);
        var buttons = capture?.Buttons ?? 0;
        var time = Environment.TickCount64;
        var doubleClick = (buttons & messages.Mask) == 0
            && window.LastMouseDown is { } previous && previous.Recipient == recipient && previous.Button == button
            && time - previous.Time <= Win32.GetDoubleClickTime()
            && Math.Abs((long)screen.X - previous.Position.X) * 2 <= Win32.GetSystemMetrics(Win32.SM_CXDOUBLECLK)
            && Math.Abs((long)screen.Y - previous.Position.Y) * 2 <= Win32.GetSystemMetrics(Win32.SM_CYDOUBLECLK)
            && (Win32.GetClassLongPtr(recipient, Win32.GCL_STYLE) & Win32.CS_DBLCLKS) != 0;
        buttons |= messages.Mask;
        return async () =>
        {
            // One process-scoped lifecycle watch per capture, shared until the last held button retires.
            var watch = capture?.Watch;
            var retained = false;
            try
            {
                if (watch == null)
                    await observation.Invoke(() => watch = new RecipientWatch(observation, window, recipient), cancellation);
                return await context.Sta.Invoke(_ =>
                {
                    if (!watch!.Current()) throw RecipientWatch.Changed();
                    if (!PostWindowMouse(window, recipient, doubleClick ? messages.DoubleClick : messages.Down,
                        buttons, screen, 0, context, watch: watch)) return false;
                    window.MousePosition = position;
                    window.MouseCapture = new WindowMouseCapture(recipient, buttons, watch);
                    window.LastMouseDown = doubleClick ? null : new WindowMouseDown(recipient, button, screen, time);
                    retained = ledger.RecordWindowEvent(connection, new(app.Handle, window.Id, recipient, window), control, button,
                        false, true, token => ReleaseWindowButton(window, recipient, messages.Mask, messages.Up, token),
                        _ => ForgetWindowButton(window, messages.Mask, watch), watch.Current, false);
                    return true;
                }, cancellation);
            }
            finally { if (capture == null && !retained) watch?.Dispose(); }
        };
    }

    // Each Resolve method below validates one gesture against the window geometry that the caller read, and posts
    // nothing. It returns the step that posts the gesture, which the caller runs on the same dispatcher.

    internal static Action ResolveMoveWindowMouse(WindowState window, WindowGeometry geometry, double x, double y,
        RequestContext context)
    {
        var screen = WindowState.Point(geometry, x, y);
        var capture = window.MouseCapture;
        var recipient = capture?.Recipient ?? MouseRecipient(window, screen, context);
        WindowMousePoint(window, recipient, screen);
        return () =>
        {
            if (capture?.Watch.Current() == false) throw RecipientWatch.Changed();
            if (!PostWindowMouse(window, recipient, Win32.WM_MOUSEMOVE, capture?.Buttons ?? 0, screen, 0, context, watch: capture?.Watch))
            {
                if (!window.IsCurrent || !Win32.IsWindow(recipient) || !InputFocus.BelongsToWindow(window.Handle, recipient, Win32.IsChild))
                    throw RecipientWatch.Changed();
                return;
            }
            context.Dispatch.Posted = true;
            window.MousePosition = new Win32.Point { X = screen.X - geometry.Pixels.Left, Y = screen.Y - geometry.Pixels.Top };
        };
    }

    // Posted mouse messages take modifiers from PressedKeys, which also drives the attached keyboard state.
    // Every name resolves before the first key is recorded, so an unknown modifier leaves PressedKeys untouched.
    private static (Forms.Keys Key, bool Extended)[] WindowModifiers(WindowState window, string[] modifiers)
    {
        var keys = ModifierKeys(modifiers).Select(key => (key, key == Forms.Keys.LWin)).ToArray();
        foreach (var key in keys)
            if (window.PressedKeys.Contains(key))
                throw new NativeFailure("INPUT_BUSY", "This key or button is already held; release it before a complete action uses it");
        return keys;
    }

    private static void HoldWindowModifiers(WindowState window, (Forms.Keys Key, bool Extended)[] keys)
    {
        foreach (var key in keys) window.PressedKeys.Add(key);
    }

    private static void ReleaseWindowModifiers(WindowState window, (Forms.Keys Key, bool Extended)[] keys)
    {
        foreach (var key in keys) window.PressedKeys.Remove(key);
    }

    private static bool ReleaseWindowButton(WindowState window, nint recipient, uint mask, uint message, CancellationToken cancellation)
    {
        if (window.MouseCapture is not { } capture || capture.Recipient != recipient || (capture.Buttons & mask) == 0
            || !window.IsCurrent || !window.TryGeometry(out var geometry) || window.MousePosition is not { } position)
            throw RecipientWatch.Changed();
        var screen = new Win32.Point { X = position.X + geometry.Pixels.Left, Y = position.Y + geometry.Pixels.Top };
        if (!capture.Watch.Current()) throw RecipientWatch.Changed();
        cancellation.ThrowIfCancellationRequested();
        return PostWindowMouse(window, recipient, message, capture.Buttons & ~mask, screen, 0, null, watch: capture.Watch);
    }

    // Only retirement (including invalidation and disconnect expiry) consumes the button.
    private static void ForgetWindowButton(WindowState window, uint mask, RecipientWatch watch)
    {
        if (window.MouseCapture is not { } capture || capture.Watch != watch) return;
        var remaining = capture.Buttons & ~mask;
        window.MouseCapture = remaining == 0 ? null : capture with { Buttons = remaining };
        if (remaining == 0) watch.Dispose();
    }

    internal static Func<Task> ResolveGesture(WindowState window, WindowGeometry geometry, double fromX, double fromY,
        string button, string[] modifiers, RequestContext context, Action pressedDown, int count = 1, int hold = 0,
        (double X, double Y, int Steps, int Duration)? drag = null)
    {
        if (hold < 0 || hold > context.Config.MaxClickHoldMs)
            throw new NativeFailure("INVALID_ARGUMENT", "The requested click exceeds maxClickHoldMs");
        var messages = WindowMouseButton(button);
        var capture = window.MouseCapture;
        var buttons = capture?.Buttons ?? 0;
        if ((buttons & messages.Mask) != 0)
            throw new NativeFailure("INPUT_BUSY", "This mouse button is already held; release it before a complete action uses it");
        var from = WindowState.Point(geometry, fromX, fromY);
        var recipient = capture?.Recipient ?? MouseRecipient(window, from, context);
        WindowMousePoint(window, recipient, from);
        if (drag is { } end) WindowMousePoint(window, recipient, WindowState.Point(geometry, end.X, end.Y));
        var pressed = WindowModifiers(window, modifiers);
        var doubles = count > 1 && (Win32.GetClassLongPtr(recipient, Win32.GCL_STYLE) & Win32.CS_DBLCLKS) != 0;
        return async () =>
        {
            using var temporary = capture == null ? await context.Watch(window, recipient) : null;
            await context.Sta.Invoke(() => Perform(capture?.Watch ?? temporary!), context.Cancellation);
        };

        void Perform(RecipientWatch watch)
        {
            var last = from;
            var owed = false;
            var dispatch = context.Dispatch;
            void Post(uint message, uint mask, Win32.Point screen, int delay, Action? down = null)
            {
                if (!watch.Current()) throw RecipientWatch.Changed();
                if (!PostWindowMouse(window, recipient, message, mask, screen, delay, context, down, watch))
                    throw new NativeFailure("INPUT_BLOCKED", "Windows refused a pointer message.");
                dispatch.Posted = true;
            }
            void Move(Win32.Point point, int delay)
            {
                Post(Win32.WM_MOUSEMOVE, owed ? buttons | messages.Mask : buttons, point, delay);
                last = point;
                window.MousePosition = new Win32.Point { X = point.X - geometry.Pixels.Left, Y = point.Y - geometry.Pixels.Top };
            }
            HoldWindowModifiers(window, pressed);
            try
            {
                Move(from, 0);
                for (var click = 0; click < count; click++)
                {
                    Post(doubles && click % 2 == 1 ? messages.DoubleClick : messages.Down, buttons | messages.Mask,
                        from, hold, () => { owed = true; dispatch.PointerDown = true; pressedDown(); });
                    if (drag is { } path)
                    {
                        for (var step = 1; step <= path.Steps; step++)
                        {
                            context.Check();
                            Move(WindowState.Point(geometry, fromX + (path.X - fromX) * step / path.Steps,
                                fromY + (path.Y - fromY) * step / path.Steps), path.Duration / path.Steps);
                        }
                    }
                    Post(messages.Up, buttons, last, click + 1 < count ? WindowMessageHoldMs : 0);
                    owed = false;
                }
            }
            finally
            {
                // Exactly one cleanup attempt at the last accepted point. Never repeat a down or a move.
                try
                {
                    if (owed)
                    {
                        if (watch.Current() && PostWindowMouse(window, recipient, messages.Up, buttons, last, 0, null, watch: watch))
                            context.Posted(window, keyboard: false);
                        else dispatch.CleanupFailed = true;
                    }
                }
                catch (NativeFailure) { dispatch.CleanupFailed = true; }
                finally { ReleaseWindowModifiers(window, pressed); }
            }
        }
    }

    // System input reaches whichever window is in front, so each posting step checks the foreground and the window
    // under the point again when it runs.
    internal static Func<HoverResult> ResolveAbsoluteMove(AppState app, WindowState window, Win32.Point point, RequestContext context)
    {
        Hit(app, window, point, context);
        var move = Move(point);
        return () =>
        {
            var before = CursorPosition();
            Hit(app, window, point, context);
            context.Check();
            Send(context, window, move);
            return new HoverResult(true, HoverRoute.SystemPointer, before.X != point.X || before.Y != point.Y);
        };
    }

    internal static Func<HoverResult> ResolveRelativeMove(AppState app, WindowState window, int dx, int dy, RequestContext context)
    {
        // A captured mouse can deliver motion to the foreground window outside its bounds.
        Windows.RequireForeground(app, window, context);
        var move = Mouse(Win32.MOUSEEVENTF_MOVE, dx, dy);
        return () =>
        {
            Windows.RequireForeground(app, window, context);
            context.Check();
            Send(context, window, move);
            // SendInput queues motion. A locked pointer can stay at the same screen position.
            return new HoverResult(true, HoverRoute.SystemPointer, dx != 0 || dy != 0);
        };
    }

    private static Win32.Point CursorPosition() => Win32.GetCursorPos(out var point)
        ? point : throw new NativeFailure("INPUT_UNAVAILABLE", "The current pointer position is unavailable");

    internal static Func<bool> ResolveButtonDown(Guid connection, AppState app, WindowState window, string button, RequestContext context)
    {
        var flags = Button(button);
        var point = CursorPosition();
        Hit(app, window, point, context);
        context.HeldInputs.RequireDownAvailable(connection, new(app.Handle, window.Id), flags.Control, button);
        return () =>
        {
            var current = CursorPosition();
            Hit(app, window, current, context);
            context.Check();
            return context.HeldInputs.Down(connection, new(app.Handle, window.Id),
                flags.Control, button, Mouse(flags.Down), Mouse(flags.Up), context.Cancellation);
        };
    }

    private static (ushort Control, uint Down, uint Up) AvailableButton(string button, int count, Forms.Keys[] keys, RequestContext context)
    {
        if (button != "left" && count != 1) throw new NativeFailure("UNSUPPORTED", "Only left clicks support double-click");
        var flags = Button(button);
        context.HeldInputs.RequireAvailable(flags.Control);
        foreach (var key in keys) context.HeldInputs.RequireAvailable((ushort)key);
        return flags;
    }

    internal static Action ResolveClick(AppState app, WindowState window, WindowGeometry geometry, double x, double y, string button,
        int count, string[] modifiers, RequestContext context)
    {
        var keys = ModifierKeys(modifiers);
        var flags = AvailableButton(button, count, keys, context);
        Hit(app, window, WindowState.Point(geometry, x, y), context);
        return () =>
        {
            context.Check();
            WithModifiers(keys, context, window, () =>
            {
                var point = WindowState.Point(window.RequireObservation(app, context), x, y);
                Hit(app, window, point, context);
                var events = new List<Win32.Input> { Move(point) };
                for (var click = 0; click < count; click++) { events.Add(Mouse(flags.Down)); events.Add(Mouse(flags.Up)); }
                SendSequence(events.ToArray(), context, window, accepted => { if (accepted >= 2 && accepted % 2 == 0) Release(context, window, Mouse(flags.Up)); });
            });
        };
    }

    internal static Func<Task> ResolveHoldClick(AppState app, WindowState window, WindowGeometry geometry, double x, double y,
        string button, int count, string[] modifiers, int holdMs, RequestContext context, Action pressedDown)
    {
        var keys = ModifierKeys(modifiers);
        var flags = AvailableButton(button, count, keys, context);
        Hit(app, window, WindowState.Point(geometry, x, y), context);
        return async () =>
        {
            var attempted = new List<Forms.Keys>();
            var buttonAttempted = false;
            context.Check();
            try
            {
                foreach (var key in keys)
                {
                    context.Check();
                    context.HeldInputs.RequireAvailable((ushort)key);
                    Send(context, window, Keyboard(key, flags: key == Forms.Keys.LWin ? 1u : 0));
                    attempted.Add(key);
                }
                var point = WindowState.Point(window.RequireObservation(app, context), x, y);
                Hit(app, window, point, context);
                Send(context, window, Move(point));
                for (var click = 0; click < count; click++)
                {
                    Hit(app, window, point, context);
                    Send(context, window, Mouse(flags.Down));
                    buttonAttempted = true;
                    pressedDown();
                    await Task.Delay(holdMs, context.Cancellation);
                    Windows.RequireForeground(app, window, context);
                    Send(context, window, Mouse(flags.Up));
                    buttonAttempted = false;
                }
            }
            finally
            {
                if (buttonAttempted) Release(context, window, Mouse(flags.Up));
                foreach (var key in attempted.AsEnumerable().Reverse()) Release(context, window, Keyboard(key, flags: 2u | (key == Forms.Keys.LWin ? 1u : 0)));
            }
        };
    }

    internal static Action ResolveScroll(AppState app, WindowState window, WindowGeometry geometry, double x, double y, int deltaX,
        int deltaY, RequestContext context)
    {
        var point = WindowState.Point(geometry, x, y);
        Hit(app, window, point, context);
        uint lines = 1, columns = 1;
        if (deltaY != 0 && (!Win32.SystemParametersInfo(0x0068, 0, out lines, 0) || lines == uint.MaxValue || lines == 0)
            || deltaX != 0 && (!Win32.SystemParametersInfo(0x006C, 0, out columns, 0) || columns == 0))
            throw new NativeFailure("UNSUPPORTED", "Windows wheel scrolling does not currently use line/character units");
        var events = new List<Win32.Input> { Move(point) };
        if (deltaY != 0) events.Add(Mouse(Win32.MOUSEEVENTF_WHEEL, data: unchecked((uint)(int)Math.Round(deltaY * 120d / lines))));
        if (deltaX != 0) events.Add(Mouse(Win32.MOUSEEVENTF_HWHEEL, data: unchecked((uint)(int)Math.Round(-deltaX * 120d / columns))));
        return () =>
        {
            Hit(app, window, point, context);
            context.Check();
            Send(context, window, events.ToArray());
        };
    }

    // A held button refuses the drag before the window's observation is read, so a busy button is reported as such.
    internal static (WindowGeometry Geometry, Func<Task> Drag) ResolveDrag(AppState app, WindowState window, double fromX, double fromY,
        double toX, double toY, string button, string[] modifiers, int durationMs, int steps, RequestContext context, Action pressedDown)
    {
        var flags = Button(button);
        context.HeldInputs.RequireAvailable(flags.Control);
        var geometry = window.RequireObservation(app, context);
        var keys = ModifierKeys(modifiers);
        foreach (var key in keys) context.HeldInputs.RequireAvailable((ushort)key);
        _ = WindowState.Point(geometry, toX, toY);
        Hit(app, window, WindowState.Point(geometry, fromX, fromY), context);
        return (geometry, async () =>
        {
            var attempted = new List<Forms.Keys>();
            var buttonAttempted = false;
            context.Check();
            try
            {
                foreach (var key in keys)
                {
                    context.Check();
                    context.HeldInputs.RequireAvailable((ushort)key);
                    Send(context, window, Keyboard(key, flags: key == Forms.Keys.LWin ? 1u : 0));
                    attempted.Add(key);
                }
                var current = window.RequireObservation(app, context);
                var from = WindowState.Point(current, fromX, fromY);
                Hit(app, window, from, context);
                Send(context, window, Move(from), Mouse(flags.Down));
                buttonAttempted = true;
                pressedDown();
                for (var step = 1; step <= steps; step++)
                {
                    await Task.Delay(TimeSpan.FromMilliseconds(durationMs / (double)steps), context.Cancellation);
                    current = window.RequireObservation(app, context);
                    Windows.RequireForeground(app, window, context);
                    Send(context, window, Move(WindowState.Point(current, fromX + (toX - fromX) * step / steps, fromY + (toY - fromY) * step / steps)));
                }
            }
            finally
            {
                if (buttonAttempted) Release(context, window, Mouse(flags.Up));
                foreach (var key in attempted.AsEnumerable().Reverse()) Release(context, window, Keyboard(key, flags: 2u | (key == Forms.Keys.LWin ? 1u : 0)));
            }
        });
    }
}
