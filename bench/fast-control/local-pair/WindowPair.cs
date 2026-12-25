// Local, standalone observation target. Never dispatches input, activates a window, or reads other apps.
// Compile with PairSignals.cs in an empty per-run directory. Only the operator starts A.
#if PAIR_CANDIDATE
#nullable disable
using Timer = System.Windows.Forms.Timer;
#endif
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

sealed class PairWindow : Form
{
    protected override bool ShowWithoutActivation { get { return true; } }
    public Action TitleMouseDown;
    public Action ObjectQuery;
    protected override void WndProc(ref Message message)
    {
        if (message.Msg == 0x003D && ObjectQuery != null) ObjectQuery(); // WM_GETOBJECT; caller unknown
        if ((message.Msg == 0x00A1 || message.Msg == 0x00A4 || message.Msg == 0x00A7 || message.Msg == 0x00AB) && TitleMouseDown != null)
            TitleMouseDown(); // non-client mouse down on this form only
        base.WndProc(ref message);
    }
    public PairWindow(string role, string run, int x, int y, int width)
    {
        Text = role + "  /  " + run;
        Font = new Font("Microsoft YaHei UI", 10F);
        BackColor = Color.White;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.Manual;
        MaximizeBox = MinimizeBox = false;
        AutoScaleMode = AutoScaleMode.None;
        ClientSize = new Size(width, 214);
        Location = new Point(x, y);
    }
    public Label Line(string name, int y, string text)
    {
        var l = new Label { Name = name, Left = 18, Top = y, Width = ClientSize.Width - 36, Height = 44, Text = text, ForeColor = Color.FromArgb(38, 57, 77) };
        Controls.Add(l);
        return l;
    }
}

sealed class Target : TextBox
{
    public Func<bool> CanReceive;
    public Action ObjectQuery;
    bool consumed;
    protected override void WndProc(ref Message message)
    {
        if (message.Msg == 0x003D && ObjectQuery != null) ObjectQuery(); // WM_GETOBJECT on the edit itself
        if (message.Msg == 0x000C && CanReceive != null) // WM_SETTEXT, this test field only
        {
            if (consumed || !CanReceive() || message.LParam == IntPtr.Zero || Marshal.PtrToStringUni(message.LParam) != Trial.Expected)
            {
                message.Result = IntPtr.Zero;
                return;
            }
            consumed = true;
        }
        base.WndProc(ref message);
    }
}

static partial class Trial
{
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    public const string Expected = "PAIR-OK";
    static readonly Stopwatch Clock = Stopwatch.StartNew();
    static readonly Timer Tick = new Timer { Interval = 40 };
    static PairWindow a, b;
    static Label status, receipt;
    static Target field;
    static StreamWriter log;
    static int writes, samples;
    static bool lost, exact, closing;
    static readonly PairSignals signals = new PairSignals();
    static string phase = "opening";
    static long at, lastSample;
    static long? firstBQueryMs;
    static string Flag(bool value) { return value ? "true" : "false"; }
    static string Time(long? value) { return value.HasValue ? value.Value.ToString() : "null"; }
    static void Record(string name, string cause = "")
    {
        phase = name;
        at = Clock.ElapsedMilliseconds;
        log.WriteLine("{\"event\":\"" + name + "\",\"ms\":" + at + ",\"samples\":" + samples +
            ",\"cause\":\"" + cause + "\",\"bActivations\":" + signals.Activations +
            ",\"bActivationMs\":" + Time(signals.FirstActivationMs) +
            ",\"bForeground\":" + (signals.ForegroundAtActivation.HasValue ? Flag(signals.ForegroundAtActivation.Value) : "null") +
            ",\"bMouseMs\":" + Time(signals.FirstMouseDownMs) + ",\"firstBQueryMs\":" + Time(firstBQueryMs) +
#if PAIR_CANDIDATE
            ",\"confirmations\":" + confirmations +
            ",\"buttonMessages\":" + confirm.Messages + ",\"buttonMessageMs\":" + Time(confirm.MessageMs) +
            ",\"buttonFocusMs\":" + Time(confirm.FocusMs) + ",\"buttonDownMs\":" + Time(confirm.DownMs) +
            ",\"buttonUpMs\":" + Time(confirm.UpMs) + ",\"clickInMessage\":" + Flag(clickInMessage) +
#endif
            ",\"writes\":" + writes + ",\"lost\":" + Flag(lost) + ",\"touched\":" + Flag(signals.Touched) + ",\"exact\":" + Flag(exact) + "}");
    }
    static bool Measuring { get { return phase == "armed" || phase == "ready" || phase == "received" || phase == "confirmed"; } }
    static void Stop(string reason, string cause)
    {
        if (closing || phase == "stopped" || phase == "observed") return;
#if PAIR_CANDIDATE
        CancelCandidate();
#endif
        Record("stopped", cause);
        field.ReadOnly = true;
        status.Text = reason + "，已停止。稍后自动关闭。";
        receipt.Text = "STOPPED";
    }
    static bool CheckA()
    {
        if (!Measuring || closing) return false;
        if (GetForegroundWindow() != a.Handle || a.WindowState == FormWindowState.Minimized)
        {
            lost = true; Stop("A 不在前台", "a-not-foreground"); return false;
        }
#if PAIR_CANDIDATE
        if (confirm.Interrupted) { Stop("确认按钮状态异常", "button-interrupted"); return false; }
#endif
        if (Clock.ElapsedMilliseconds - lastSample > 1000 || Clock.ElapsedMilliseconds - at > 60000)
        {
            Stop("观察超时", "monitor-timeout"); return false;
        }
        return true;
    }
    static void OnBPress()
    {
        if (!closing && signals.OnMouseDown(phase, Clock.ElapsedMilliseconds)) Stop("B 收到鼠标按下", "b-mouse-down");
    }
    static void OnBActivation(object sender, EventArgs args)
    {
        if (closing) return;
        IntPtr fg = GetForegroundWindow();
        bool? isB = fg == IntPtr.Zero ? (bool?)null : fg == b.Handle;
        if (signals.OnActivation(phase, Clock.ElapsedMilliseconds, isB)) Stop("B 窗口激活", "b-activated");
    }
    static void OnTick(object sender, EventArgs args)
    {
        long now = Clock.ElapsedMilliseconds;
        if (phase == "shown" && now - at > 120000) Stop("未开始", "start-timeout");
        if (phase == "observed" || phase == "stopped")
        {
            if (now - at >= 8000) a.Close();
            return;
        }
        if (!CheckA()) return;
        lastSample = now; samples++;
        if (phase == "armed" && now - at >= 550 && samples >= 4)
        {
            Record("ready"); field.ReadOnly = false; receipt.Text = "READY";
#if PAIR_CANDIDATE
            RunCandidate();
#endif
        }
#if PAIR_CANDIDATE
        if (!confirmationVerified || phase != "confirmed") return;
#else
        if (phase != "received") return;
#endif
        if (now - at >= 1300)
        {
            Record("observed"); status.Text = "观察结束。两窗将在 8 秒后关闭。";
            receipt.Text = "OBSERVED  /  1";
        }
    }
    [STAThread]
    static void Main()
    {
        string folder = AppDomain.CurrentDomain.BaseDirectory;
        string run = new DirectoryInfo(folder).Name;
        if (!System.Text.RegularExpressions.Regex.IsMatch(run, "^pair-[0-9a-f]{8}$")) return;
        string file = Path.Combine(folder, "events.jsonl");
        if (File.Exists(file)) return; // no replay in the same directory
        using (log = new StreamWriter(new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.Read)))
        {
            log.AutoFlush = true;
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Rectangle area = Screen.PrimaryScreen.WorkingArea;
            int width = Math.Min(388, area.Width / 2 - 36);
            if (width < 270 || area.Height < 300) return;
            int top = area.Top + (area.Height - 260) / 2;
            int mid = area.Left + area.Width / 2;
            a = new PairWindow("A", run, mid - width - 22, top, width);
            b = new PairWindow("B", run, mid + 8, top, width);
            a.Line("headingA", 20, "A    前台窗口  ·  只点一次下方按钮");
            b.Line("headingB", 20, "B    后台收件  ·  请勿点击或输入");
            status = a.Line("statusA", 145, "请保持 A 在前台。关闭任一窗口可退出。");
            receipt = b.Line("statusB", 145, "WAITING");
            var start = new Button { Name = "startA", Text = "开始一次后台填写", Left = 18, Top = 71, Width = width - 36, Height = 48, FlatStyle = FlatStyle.Flat, BackColor = Color.FromArgb(17, 92, 145), ForeColor = Color.White };
            field = new Target { Name = "localPairB", AccessibleName = "localPairB", Left = 18, Top = 78, Width = width - 36, ReadOnly = true, ShortcutsEnabled = false, TabStop = false };
            a.Controls.Add(start); b.Controls.Add(field);
#if PAIR_CANDIDATE
            start.Text = "开始一次填写和确认";
            field.Top = 60; receipt.Top = 157;
            confirm = new ReceiptButton { Name = ButtonId, AccessibleName = ButtonId, Text = Caption,
                Left = 18, Top = 100, Width = width - 36, Height = 37, TabStop = false };
            confirm.Click += delegate {
                confirmations++;
                clickInMessage = confirm.InMessage;
                if (!confirmArmed || !clickInMessage || confirm.Messages != 1 || abort.IsCancellationRequested ||
                    phase != "received" || !CheckA() || confirmations != 1 || field.Text != Expected || !field.ReadOnly)
                { Stop("非预期确认", "unexpected-confirm"); return; }
                confirmArmed = false;
                Record("confirmed"); receipt.Text = "已收到一次填写和确认";
            };
            b.Controls.Add(confirm);
#endif
            start.Click += delegate {
                if (phase != "shown" || GetForegroundWindow() != a.Handle) return;
                Record("armed"); lastSample = at; start.Text = "请保持此窗口在前台";
                status.Text = "请勿再操作，验证完成后会自动关闭。";
            };
#if PAIR_CANDIDATE
            field.CanReceive = delegate { return sending && phase == "ready" && writes == 0 && CheckA(); };
            a.FormClosing += delegate { CancelCandidate(); };
#else
            field.CanReceive = delegate { return phase == "ready" && writes == 0 && CheckA(); };
#endif
            field.TextChanged += delegate {
                writes++; exact = field.Text == Expected;
                if (phase != "ready" || !CheckA() || writes != 1 || !exact) { Stop("非预期收件", "unexpected-write"); return; }
                Record("received"); field.ReadOnly = true; receipt.Text = "RECEIVED  /  1";
            };
            field.ObjectQuery = b.ObjectQuery = delegate { if (!firstBQueryMs.HasValue) firstBQueryMs = Clock.ElapsedMilliseconds; };
            b.TitleMouseDown = OnBPress;
            b.MouseDown += delegate { OnBPress(); };
            foreach (Control item in b.Controls) item.MouseDown += delegate { OnBPress(); };
            b.Activated += OnBActivation;
            a.Deactivate += delegate { if (Measuring && !closing) { lost = true; Stop("A 失去前台", "a-deactivated"); } };
            a.Shown += delegate {
                b.Show();
                if (phase == "opening") Record("shown"); // never overwrite a stop during Show
                Tick.Start();
            };
            Tick.Tick += OnTick;
            a.FormClosing += delegate { closing = true; Tick.Stop(); if (!b.IsDisposed) b.Close(); };
            b.FormClosed += delegate { if (!closing) a.Close(); };
            Application.Run(a);
            Record("closed");
        }
    }
}
