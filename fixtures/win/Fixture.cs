// 原生窗口靶子：dsh-cua-fixture.exe <forms|forms-dpi|wpf|drag> <标题> [x] [y] [宽] [高]
// forms 不声明 DPI 感知（老式程序的常见情况，高缩放下由系统拉伸）；forms-dpi 和 drag 声明系统级 DPI 感知。
// drag：整个窗口是一块空白面板，记录鼠标按下、抬起的屏幕坐标和移动次数，用来测只能靠坐标操作的场景。
// jiggle：不开窗口，在 <x> 毫秒内每隔 <y> 毫秒把系统鼠标来回移动 1 像素，模拟“用户正在用电脑”（真实系统输入）。
// 同一组控件（text1 文本框、button1 按钮、check1 复选框、combo1 下拉框）分别用 WinForms 和 WPF 实现。
// 控件事件以 JSON 行写到标准输出，测试据此判断操作是否真的生效，不依赖 DSH 自己的说法。
// 用 .NET Framework 自带的 csc 编译（C# 5 语法）。
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using WpfAutomation = System.Windows.Automation.AutomationProperties;

static class Fixture
{
    static readonly object Gate = new object();

    internal static void Emit(string field, string value, string via)
    {
        lock (Gate)
        {
            Console.Out.WriteLine("{\"field\":" + Q(field) + ",\"value\":" + Q(value) + ",\"via\":" + Q(via) + ",\"t\":" + Environment.TickCount + "}");
            Console.Out.Flush();
        }
    }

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

    [DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();

    [STAThread]
    static int Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        string mode = args.Length > 0 ? args[0] : "forms";
        string title = args.Length > 1 ? args[1] : "dsh-cua fixture";
        int x = args.Length > 2 ? int.Parse(args[2]) : 120;
        int y = args.Length > 3 ? int.Parse(args[3]) : 120;
        int w = args.Length > 4 ? int.Parse(args[4]) : 520;
        int h = args.Length > 5 ? int.Parse(args[5]) : 360;
        if (mode == "forms-dpi" || mode == "drag") SetProcessDPIAware();
        if (mode == "jiggle") { Jiggle.Run(x, y); return 0; }
        if (mode == "wpf") WpfFixture.Run(title, x, y, w, h);
        else if (mode == "drag") DragFixture.Run(title, x, y, w, h);
        else FormsFixture.Run(title, x, y, w, h, mode);
        return 0;
    }
}

static class FormsFixture
{
    internal static void Run(string title, int x, int y, int w, int h, string mode)
    {
        Application.EnableVisualStyles();
        var form = new Form();
        form.Text = title;
        form.StartPosition = FormStartPosition.Manual;
        form.Left = x; form.Top = y; form.Width = w; form.Height = h;
        var text = new TextBox(); text.Name = "text1"; text.AccessibleName = "文本 1"; text.Left = 20; text.Top = 20; text.Width = 300;
        var button = new Button(); button.Name = "button1"; button.Text = "确定"; button.Left = 20; button.Top = 60; button.Width = 120;
        var check = new CheckBox(); check.Name = "check1"; check.Text = "选项"; check.Left = 20; check.Top = 100;
        var combo = new ComboBox(); combo.Name = "combo1"; combo.AccessibleName = "下拉 1"; combo.DropDownStyle = ComboBoxStyle.DropDownList;
        combo.Left = 20; combo.Top = 140; combo.Width = 200; combo.Items.AddRange(new object[] { "甲", "乙", "丙" });
        int clicks = 0;
        text.TextChanged += delegate { Fixture.Emit("text1", text.Text, "TextChanged"); };
        button.Click += delegate { clicks++; Fixture.Emit("button1", clicks.ToString(), "Click"); };
        check.CheckedChanged += delegate { Fixture.Emit("check1", check.Checked ? "true" : "false", "CheckedChanged"); };
        combo.SelectedIndexChanged += delegate { Fixture.Emit("combo1", Convert.ToString(combo.SelectedItem), "SelectedIndexChanged"); };
        form.Controls.AddRange(new Control[] { text, button, check, combo });
        form.Shown += delegate { Fixture.Emit("ready", mode, "Shown"); };
        Application.Run(form);
    }
}

static class WpfFixture
{
    internal static void Run(string title, int x, int y, int w, int h)
    {
        var window = new System.Windows.Window();
        window.Title = title;
        window.WindowStartupLocation = System.Windows.WindowStartupLocation.Manual;
        window.Left = x; window.Top = y; window.Width = w; window.Height = h;
        var panel = new System.Windows.Controls.StackPanel();
        panel.Margin = new System.Windows.Thickness(16);
        var text = new System.Windows.Controls.TextBox();
        WpfAutomation.SetAutomationId(text, "text1"); WpfAutomation.SetName(text, "文本 1");
        text.Width = 300; text.HorizontalAlignment = System.Windows.HorizontalAlignment.Left;
        var button = new System.Windows.Controls.Button();
        WpfAutomation.SetAutomationId(button, "button1"); button.Content = "确定";
        button.Width = 120; button.HorizontalAlignment = System.Windows.HorizontalAlignment.Left; button.Margin = new System.Windows.Thickness(0, 12, 0, 0);
        var check = new System.Windows.Controls.CheckBox();
        WpfAutomation.SetAutomationId(check, "check1"); check.Content = "选项"; check.Margin = new System.Windows.Thickness(0, 12, 0, 0);
        var combo = new System.Windows.Controls.ComboBox();
        WpfAutomation.SetAutomationId(combo, "combo1"); WpfAutomation.SetName(combo, "下拉 1");
        combo.Width = 200; combo.HorizontalAlignment = System.Windows.HorizontalAlignment.Left; combo.Margin = new System.Windows.Thickness(0, 12, 0, 0);
        combo.Items.Add("甲"); combo.Items.Add("乙"); combo.Items.Add("丙");
        int clicks = 0;
        text.TextChanged += delegate { Fixture.Emit("text1", text.Text, "TextChanged"); };
        button.Click += delegate { clicks++; Fixture.Emit("button1", clicks.ToString(), "Click"); };
        check.Checked += delegate { Fixture.Emit("check1", "true", "Checked"); };
        check.Unchecked += delegate { Fixture.Emit("check1", "false", "Unchecked"); };
        combo.SelectionChanged += delegate { Fixture.Emit("combo1", Convert.ToString(combo.SelectedItem), "SelectionChanged"); };
        panel.Children.Add(text); panel.Children.Add(button); panel.Children.Add(check); panel.Children.Add(combo);
        window.Content = panel;
        window.ContentRendered += delegate { Fixture.Emit("ready", "wpf", "ContentRendered"); };
        new System.Windows.Application().Run(window);
    }
}
static class DragFixture
{
    internal static void Run(string title, int x, int y, int w, int h)
    {
        Application.EnableVisualStyles();
        var form = new Form();
        form.Text = title;
        form.StartPosition = FormStartPosition.Manual;
        form.Left = x; form.Top = y; form.Width = w; form.Height = h;
        var panel = new Panel();
        panel.Name = "canvas1";
        panel.Dock = DockStyle.Fill;
        panel.BackColor = System.Drawing.Color.White;
        bool down = false;
        int moves = 0;
        panel.MouseDown += (s, e) => { down = true; moves = 0; var p = panel.PointToScreen(e.Location); Fixture.Emit("down", p.X + "," + p.Y, "MouseDown"); };
        panel.MouseMove += (s, e) => { if (down) moves++; };
        panel.MouseUp += (s, e) => { down = false; var p = panel.PointToScreen(e.Location); Fixture.Emit("moves", moves.ToString(), "MouseUp"); Fixture.Emit("up", p.X + "," + p.Y, "MouseUp"); };
        form.Controls.Add(panel);
        form.Shown += delegate
        {
            var r = form.Bounds;
            Fixture.Emit("bounds", r.Left + "," + r.Top + "," + r.Width + "," + r.Height, "Shown");
            Fixture.Emit("ready", "drag", "Shown");
        };
        Application.Run(form);
    }
}
static class Jiggle
{
    [DllImport("user32.dll")]
    static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
    const uint MOUSEEVENTF_MOVE = 0x0001;

    internal static void Run(int durationMs, int intervalMs)
    {
        Fixture.Emit("ready", "jiggle", "Start");
        var until = Environment.TickCount + durationMs;
        int ticks = 0, sign = 1;
        while (Environment.TickCount < until)
        {
            mouse_event(MOUSEEVENTF_MOVE, sign, 0, 0, UIntPtr.Zero);
            sign = -sign;
            ticks++;
            System.Threading.Thread.Sleep(intervalMs);
        }
        Fixture.Emit("done", ticks.ToString(), "End");
    }
}
