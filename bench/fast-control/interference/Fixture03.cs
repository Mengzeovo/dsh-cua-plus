// 03 工单受控靶子：无敏感内容的窗口 A、目标 B、B 的归属模态框、同进程无关窗口。
// 仅用 .NET Framework C# 5 语法编译；只被动记录自身窗口消息、控件事件与前台句柄变化，不注入输入、不动指针或剪贴板。
// 用法：Fixture03.exe <a|b> <窗口标题> [x] [y] [宽] [高]
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;

sealed class Fixture03 : Form, IMessageFilter
{
    const int GA_ROOT = 2;
    const uint GW_OWNER = 4;
    const int WM_KEYDOWN = 0x0100, WM_CHAR = 0x0102, WM_LBUTTONDOWN = 0x0201, WM_MOUSEWHEEL = 0x020A;

    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, int flags);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
    [DllImport("user32.dll")] static extern int GetMessageTime();
    [DllImport("kernel32.dll")] static extern ulong GetTickCount64();

    readonly string mode, role, tag;
    readonly Form mainForm;
    readonly Dictionary<IntPtr, string> roots = new Dictionary<IntPtr, string>();
    readonly Dictionary<string, int> clickCounts = new Dictionary<string, int>();
    readonly Label status = new Label { Left = 20, Top = 260, Width = 460, Text = "状态：就绪" };
    Panel textHost, lateSlot;
    TextBox textB;
#if PREPARED_A
    Button prepareA;
#endif
#if FOCUS_FIXTURE
    Button submitB;
#endif
#if BUTTON_MESSAGE_FIXTURE
    // Only observe this fixture’s own submit control. Never consume or synthesize any message.
    sealed class ObservedSubmit : Button
    {
        [DllImport("user32.dll")] static extern uint InSendMessageEx(IntPtr reserved);
        [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
        int messages;
        long? enteredAt;
        bool sent, inside, focus, down, up;
        bool? pointerSame;

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x0007) focus = true; // WM_SETFOCUS
            if (m.Msg == WM_LBUTTONDOWN) down = true;
            if (m.Msg == 0x0202) up = true;
            if (m.Msg != 0x00F5) { base.WndProc(ref m); return; } // BM_CLICK
            messages++;
            enteredAt = WallMs();
            sent = InSendMessageEx(IntPtr.Zero) == 1; // ISMEX_SEND, not posted or already replied
            Point before, after;
            bool known = GetCursorPos(out before);
            inside = true;
            try { base.WndProc(ref m); }
            finally
            {
                inside = false;
                pointerSame = known && GetCursorPos(out after) && before == after;
            }
        }

        public string Trace()
        {
            return ",\"buttonTrace\":{\"messages\":" + messages + ",\"enteredAt\":" + (enteredAt.HasValue ? enteredAt.ToString() : "null") +
                ",\"sent\":" + Flag(sent) + ",\"inMessage\":" + Flag(inside) +
                ",\"pointerSame\":" + (pointerSame.HasValue ? Flag(pointerSame.Value) : "null") +
                ",\"focus\":" + Flag(focus) + ",\"down\":" + Flag(down) + ",\"up\":" + Flag(up) + "}";
        }
    }
#endif

    Form dialog, unrelated;
    IntPtr lastFg = IntPtr.Zero;
    Timer fgTimer;
    Timer lateTimer;
    int seq;

#if GUARD05_FIXTURE
#if SHELL_WITNESS
    protected override bool ShowWithoutActivation { get { return true; } }
#else
    protected override bool ShowWithoutActivation { get { return role == "B"; } }
#endif
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetActiveWindow();
    [DllImport("user32.dll")] static extern IntPtr GetFocus();
    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("kernel32.dll", ExactSpelling = true)] static extern void GetStartupInfoW(out StartupInfo info);

    // Native STARTUPINFOW layout. Never dereference or log strings or standard handles.
    [StructLayout(LayoutKind.Sequential)]
    struct StartupInfo
    {
        public uint cb;
        public IntPtr reserved, desktop, title;
        public uint x, y, xSize, ySize, xChars, yChars, fill, flags;
        public ushort showWindow, reservedSize;
        public IntPtr reservedBytes, stdin, stdout, stderr;
    }

    static IntPtr beforeCreateHwnd;
    static uint beforeCreatePid;
    static string Flag(bool value) { return value ? "true" : "false"; }

    // One diagnostic on A.Shown, not an extra event or a substitute for foreground evidence.
    string StartupEvidence(IntPtr foreground)
    {
        const uint STARTF_USESHOWWINDOW = 1;
        StartupInfo info;
        GetStartupInfoW(out info);
        IntPtr shell = GetShellWindow();
        string desktop = shell == IntPtr.Zero || foreground == IntPtr.Zero ? "null" : Flag(foreground == shell);
        string command = (info.flags & STARTF_USESHOWWINDOW) == 0 ? "null" : info.showWindow.ToString();
        return ",\"startup\":{\"beforeCreateHwnd\":" + beforeCreateHwnd.ToInt64() +
            ",\"beforeCreatePid\":" + beforeCreatePid +
            ",\"showCommand\":" + command +
            ",\"showWithoutActivation\":" + Flag(ShowWithoutActivation) +
            ",\"visibleStyle\":" + Flag(IsWindowVisible(Handle)) +
            ",\"minimized\":" + Flag(IsIconic(Handle)) +
            ",\"threadActiveHwnd\":" + GetActiveWindow().ToInt64() +
            ",\"threadFocusHwnd\":" + GetFocus().ToInt64() +
            ",\"shellDesktop\":" + desktop + "}";
    }

    // PID is evidence; the short process name is diagnostic only. No foreign title or path.
    static string ForegroundIdentity(IntPtr fg, bool describe)
    {
        uint pid;
        if (GetWindowThreadProcessId(fg, out pid) == 0) pid = 0;
        string info = ",\"foregroundHwnd\":" + fg.ToInt64() + ",\"foregroundPid\":" + pid;
        if (!describe || pid == 0) return info;
        try
        {
            using (var process = System.Diagnostics.Process.GetProcessById((int)pid))
                return info + ",\"foregroundProcess\":" + Q(process.ProcessName);
        }
        catch (ArgumentException) { } // Process exited or access unavailable.
        catch (InvalidOperationException) { }
        catch (System.ComponentModel.Win32Exception) { }
        return info;
    }
#endif

    static string Q(string s)
    {
        var b = new StringBuilder("\"");
        foreach (var c in s ?? "")
        {
            if (c == '"' || c == '\\') b.Append('\\').Append(c);
            else if (c < 0x20) b.Append("\\u").Append(((int)c).ToString("x4"));
            else b.Append(c);
        }
        return b.Append('"').ToString();
    }

    static string Hash16(string text)
    {
        using (var sha = SHA256.Create())
        {
            byte[] h = sha.ComputeHash(Encoding.UTF8.GetBytes(text ?? ""));
            var sb = new StringBuilder();
            for (int i = 0; i < 8; i++) sb.Append(h[i].ToString("x2"));
            return sb.ToString();
        }
    }

    static ulong NowTick() { return GetTickCount64(); }
    static long WallMs() { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }

    void Emit(string field, string via, string value, IntPtr hwnd, IntPtr topHwnd, string extra, IntPtr? observedForeground = null)
    {
#if GUARD05_FIXTURE
        // Keep the observer identity distinct from the window that took the foreground.
        if (field == "foreground") topHwnd = Handle;
#endif
        string r = role;
        if (topHwnd != IntPtr.Zero && roots.ContainsKey(topHwnd)) r = roots[topHwnd];
        ulong owner = topHwnd == IntPtr.Zero ? 0UL : (ulong)GetWindow(topHwnd, GW_OWNER).ToInt64();
        string line = "{\"seq\":" + (++seq) +
            ",\"field\":" + Q(field) +
            ",\"via\":\"" + via + "\"" +
            ",\"value\":" + Q(value) +
            ",\"role\":" + Q(r) +
            ",\"pid\":" + System.Diagnostics.Process.GetCurrentProcess().Id +
            ",\"hwnd\":" + (hwnd == IntPtr.Zero ? 0 : hwnd.ToInt64()) +
            ",\"window\":" + (topHwnd == IntPtr.Zero ? 0 : topHwnd.ToInt64()) +
            ",\"windowHwnd\":" + (topHwnd == IntPtr.Zero ? 0 : topHwnd.ToInt64()) +
            ",\"ownerHwnd\":" + owner +
            ",\"tick\":" + NowTick() +
            ",\"wall\":" + WallMs() +
#if GUARD05_FIXTURE
            ",\"title\":" + Q(Text) + ForegroundIdentity(observedForeground ?? GetForegroundWindow(), field == "ready" || field == "foreground") +
#if SHELL_WITNESS
            ",\"shellHwnd\":" + GetShellWindow().ToInt64() +
#endif
            ",\"controlHwnd\":" + (textB == null || !textB.IsHandleCreated ? 0 : textB.Handle.ToInt64()) +
#if PREPARED_A
            ",\"prepareHwnd\":" + (prepareA == null || !prepareA.IsHandleCreated ? 0 : prepareA.Handle.ToInt64()) +
#endif
#if FOCUS_FIXTURE
            ",\"buttonHwnd\":" + (submitB == null || !submitB.IsHandleCreated ? 0 : submitB.Handle.ToInt64()) +
#if BUTTON_MESSAGE_FIXTURE
            (submitB == null ? "" : ((ObservedSubmit)submitB).Trace()) +
#endif
#endif
#endif
            (extra ?? "") + "}";
        lock (roots)
        {
            Console.Out.WriteLine(line);
            Console.Out.Flush();
        }
    }

    Button MakeButton(string name, string text, int x, int y, Action onClick, Control parent)
    {
#if BUTTON_MESSAGE_FIXTURE
        Button b = name == "submitB" ? new ObservedSubmit() : new Button();
        b.Name = b.AccessibleName = name; b.Text = text; b.SetBounds(x, y, 120, 30);
#else
        var b = new Button { Name = name, AccessibleName = name, Text = text, Left = x, Top = y, Width = 120, Height = 30 };
#endif
        b.Click += delegate {
            int n; clickCounts.TryGetValue(name, out n); n++; clickCounts[name] = n;
            Form f = b.FindForm();
            Emit(name, "Click", n.ToString(), b.Handle, f == null ? IntPtr.Zero : f.Handle, null);
            onClick();
        };
        parent.Controls.Add(b);
        return b;
    }

    TextBox WireEdit(TextBox box, string name, Control parent)
    {
        box.Name = name; box.AccessibleName = name; box.Left = 12; box.Top = 10; box.Width = 340;
        box.TextChanged += delegate {
            Form f = box.FindForm();
            string val = box.Text ?? "";
            string top = f == null ? "0" : f.Handle.ToInt64().ToString();
            string extra = ",\"valueHash\":" + Q(Hash16(val)) + ",\"valueLen\":" + val.Length;
            Emit(name, "TextChanged", "len=" + val.Length, box.Handle, f == null ? IntPtr.Zero : f.Handle, extra);
        };
        box.GotFocus += delegate {
            Form f = box.FindForm();
            Emit("focus", "GotFocus", name, box.Handle, f == null ? IntPtr.Zero : f.Handle, null);
        };
        box.LostFocus += delegate {
            Form f = box.FindForm();
            Emit("focus", "LostFocus", name, box.Handle, f == null ? IntPtr.Zero : f.Handle, null);
        };
        parent.Controls.Add(box);
        return box;
    }

    void BuildBControls()
    {
        textHost = new Panel { Name = "textBSlot", Left = 20, Top = 20, Width = 370, Height = 45 };
        mainForm.Controls.Add(textHost);
        textB = new TextBox();
        WireEdit(textB, "textB", textHost);
#if FOCUS_FIXTURE
        submitB =
#endif
        MakeButton("submitB", "B确认提交", 20, 80, delegate { }, mainForm);
        MakeButton("openDialog", "打开归属弹窗", 150, 80, delegate {
            mainForm.BeginInvoke(new Action(OpenOwnedDialog));
        }, mainForm);
        MakeButton("openUnrelated", "打开无关窗口", 280, 80, delegate {
            mainForm.BeginInvoke(new Action(OpenUnrelatedWindow));
        }, mainForm);
        MakeButton("rebuildB", "重建文本框", 20, 120, RebuildTextB, mainForm);
        MakeButton("showDelayed", "延迟出现按钮", 150, 120, ScheduleLateButton, mainForm);
    }

    void RebuildTextB()
    {
        IntPtr oldHandle = textB.Handle;
        textHost.Controls.Remove(textB);
        textB.Dispose();
        textB = new TextBox();
        WireEdit(textB, "textB", textHost);
        textHost.CreateControl(); textB.CreateControl();
        Emit("textB", "Rebuilt", oldHandle.ToInt64().ToString(), textB.Handle, mainForm.Handle, null);
    }

    void ScheduleLateButton()
    {
        if (lateSlot == null) { lateSlot = new Panel { Name = "lateSlot", Left = 20, Top = 165, Width = 300, Height = 42 }; mainForm.Controls.Add(lateSlot); }
        if (lateTimer != null) lateTimer.Stop();
        lateTimer = new Timer { Interval = 600 };
        lateTimer.Tick += delegate {
            lateTimer.Stop();
            if (lateSlot.Controls.Count == 0)
            {
                var b = MakeButton("lateB", "延迟目标按钮", 0, 4, delegate { }, lateSlot);
                b.Left = 0; b.Top = 4;
            }
        };
        lateTimer.Start();
        Emit("lateB", "Scheduled", "600ms", mainForm.Handle, mainForm.Handle, null);
    }

    void OpenOwnedDialog()
    {
        if (dialog != null && !dialog.IsDisposed) { dialog.Focus(); return; }
        dialog = new Form {
            Text = "D3Dialog " + tag, StartPosition = FormStartPosition.Manual,
            Left = mainForm.Left + 90, Top = mainForm.Top + 70, Width = 380, Height = 200,
        };
        roots[dialog.Handle] = "dialogB";
        var dt = new TextBox { Name = "dialogText", AccessibleName = "弹窗文本" };
        dt.Left = 20; dt.Top = 20; dt.Width = 300;
        dt.TextChanged += delegate {
            string val = dt.Text ?? "";
            Emit("dialogText", "TextChanged", "len=" + val.Length, dt.Handle, dialog.Handle, ",\"valueHash\":" + Q(Hash16(val)) + ",\"valueLen\":" + val.Length);
        };
        dialog.Controls.Add(dt);
        MakeButton("dialogOk", "弹窗确定", 20, 65, delegate { dialog.Close(); }, dialog);
        dialog.Shown += delegate { Emit("dialog", "DialogShown", "open", dialog.Handle, dialog.Handle, null); };
        dialog.FormClosed += delegate {
            Emit("dialog", "DialogClosed", "closed", dialog.Handle, mainForm.Handle, null);
        };
        dialog.ShowDialog(mainForm);
    }

    void OpenUnrelatedWindow()
    {
        if (unrelated != null && !unrelated.IsDisposed) { unrelated.Focus(); return; }
        unrelated = new Form {
            Text = "D3Unrelated " + tag, StartPosition = FormStartPosition.Manual,
            Left = mainForm.Left + 30, Top = mainForm.Top + 240, Width = 380, Height = 180,
        };
        roots[unrelated.Handle] = "unrelatedPopup";
        MakeButton("unrelatedBtn", "无关窗口按钮", 20, 30, delegate { }, unrelated);
        unrelated.Shown += delegate { Emit("unrelated", "UnrelatedShown", "open", unrelated.Handle, unrelated.Handle, null); };
        unrelated.Show();
    }

    Fixture03(string modeArg, string title, int x, int y, int w, int h)
    {
        mode = modeArg; role = modeArg == "a" ? "A" : "B";
        tag = title.Length >= 6 ? title.Substring(title.Length - 6) : title;
        mainForm = this;
        Text = title;
        StartPosition = FormStartPosition.Manual;
        SetBounds(x, y, w, h);
        var handle = Handle; // 预创建句柄，确保 Shown 前 root 映射已就绪
        roots[handle] = role;

        if (role == "A")
        {
            var edit = new TextBox { Multiline = true, ScrollBars = ScrollBars.Vertical, Height = 95, Name = "textA", AccessibleName = "用户文本A" };
            edit.Width = 360;
            var holder = new Panel { Left = 20, Top = 16, Width = 370, Height = 100 };
            edit.Left = 0; edit.Top = 0; edit.Width = 360; edit.Height = 95;
            holder.Controls.Add(edit); mainForm.Controls.Add(holder);
            edit.TextChanged += delegate {
                string val = edit.Text ?? "";
                Emit("textA", "TextChanged", "len=" + val.Length, edit.Handle, mainForm.Handle, ",\"valueHash\":" + Q(Hash16(val)) + ",\"valueLen\":" + val.Length);
            };
            edit.GotFocus += delegate { Emit("focus", "GotFocus", "textA", edit.Handle, mainForm.Handle, null); };
#if PREPARED_A
            prepareA = MakeButton("prepareA", "准备 A  /  只点一次", 20, 124, delegate {
                prepareA.Text = "已收到  /  请勿再操作";
                status.Text = "核实前台和空闲中，窗口将自动关闭。";
            }, mainForm);
            prepareA.Size = new Size(360, 40);
            prepareA.Font = new Font("Microsoft YaHei UI", 11, FontStyle.Bold);
            prepareA.FlatStyle = FlatStyle.Flat;
            prepareA.BackColor = Color.FromArgb(20, 98, 170);
            prepareA.ForeColor = Color.White;
            status.Text = "请在 90 秒内点一次蓝色按钮，然后松开鼠标。";
            status.Top = 185;
#else
            MakeButton("buttonA", "A标记按钮", 20, 126, delegate { }, mainForm);
            var scrollPanel = new Panel { Name = "scrollA", AccessibleName = "A滚动区", Left = 20, Top = 170, Width = 370, Height = 80, AutoScroll = true };
            var inner = new Panel { Left = 0, Top = 0, Width = 340, Height = 600 };
            inner.Controls.Add(new Label { Left = 10, Top = 10, Width = 320, Height = 30, Text = "A 独立滚动区内容" });
            scrollPanel.Controls.Add(inner);
            scrollPanel.Scroll += delegate { Emit("scrollA", "Scroll", "scrolled", scrollPanel.Handle, mainForm.Handle, null); };
            mainForm.Controls.Add(scrollPanel);
            status.Top = 265;
#endif
        }
        else
        {
            BuildBControls();
            status.Top = 235;
        }
        mainForm.Controls.Add(status);

#if FOCUS_FIXTURE
        // An activation between two samples still invalidates the observation. Not a mouse event.
#if SHELL_WITNESS
        Activated += delegate { Emit("activation", "Activated", role, Handle, Handle, null); };
        Deactivate += delegate { Emit("activation", "Deactivated", role, Handle, Handle, null); };
#else
        if (role == "B") Activated += delegate { Emit("activation", "Activated", role, Handle, Handle, null); };
        else Deactivate += delegate { Emit("activation", "Deactivated", role, Handle, Handle, null); };
#endif
#endif
        fgTimer = new Timer { Interval = 20 };
#if GUARD05_FIXTURE
        ulong lastSample = 0;
#endif
        fgTimer.Tick += delegate {
            IntPtr fg = GetForegroundWindow();
            if (fg != lastFg)
            {
                string extra = ",\"fromHwnd\":" + lastFg.ToInt64() + ",\"toHwnd\":" + fg.ToInt64() + ",\"msgTick\":" + (long)GetMessageTime();
                IntPtr prev = lastFg; lastFg = fg;
                Emit("foreground", "Foreground", (prev == IntPtr.Zero ? 0 : prev.ToInt64()) + "->" + fg.ToInt64(), fg, fg, extra, fg);
            }
#if GUARD05_FIXTURE
            // Report a handoff before the pulse, using the same window observation for both.
            if (NowTick() - lastSample >= 200) {
                lastSample = NowTick();
                Emit("pulse", "Sample", role, Handle, Handle, null, fg);
            }
#endif
        };
        Shown += delegate {
            lastFg = GetForegroundWindow();
            fgTimer.Start();
            string startup = null;
#if GUARD05_FIXTURE
            if (role == "A") startup = StartupEvidence(lastFg);
#endif
            Emit("ready", "Shown", role, Handle, Handle, startup, lastFg);
        };
    }

    public bool PreFilterMessage(ref Message m)
    {
        string via = null;
        if (m.Msg == WM_LBUTTONDOWN) via = "MouseDown";
#if PREPARED_A || SHELL_WITNESS
        else if (m.Msg == 0x0202) via = "MouseUp";
        else if (m.Msg == 0x0203 || m.Msg == 0x0204 || m.Msg == 0x0207 || m.Msg == 0x020B) via = "OtherPress";
#endif
        else if (m.Msg == WM_MOUSEWHEEL) via = "Wheel";
        else if (m.Msg == WM_KEYDOWN) via = "KeyDown";
        else if (m.Msg == WM_CHAR) via = "Char";
        if (via != null)
        {
            IntPtr top = GetAncestor(m.HWnd, GA_ROOT);
            if (top != IntPtr.Zero && roots.ContainsKey(top))
            {
                string extra = ",\"msgTick\":" + (long)GetMessageTime() + ",\"msg\":" + m.Msg;
                Emit(via, via, "observed", m.HWnd, top, extra);
            }
        }
        return false;
    }

    [STAThread]
    static int Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        string mode = args.Length > 0 ? args[0] : "b";
        string title = args.Length > 1 ? args[1] : "dsh-cua-03 fixture";
        int x = args.Length > 2 ? int.Parse(args[2]) : (mode == "a" ? 40 : 560);
        int y = args.Length > 3 ? int.Parse(args[3]) : 60;
        int w = args.Length > 4 ? int.Parse(args[4]) : 430;
        int h = args.Length > 5 ? int.Parse(args[5]) : 320;
        SetProcessDPIAware();
        Application.EnableVisualStyles();
#if GUARD05_FIXTURE
        if (mode == "a") {
            beforeCreateHwnd = GetForegroundWindow();
            if (GetWindowThreadProcessId(beforeCreateHwnd, out beforeCreatePid) == 0) beforeCreatePid = 0;
        }
#endif
        var fixture = new Fixture03(mode, title, x, y, w, h);
        Application.AddMessageFilter(fixture);
        Application.Run(fixture);
        return 0;
    }
}
