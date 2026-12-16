// 原生窗口靶子：dsh-cua-fixture.exe <forms|wpf> <标题> [x] [y]
// 同一组控件（text1 文本框、button1 按钮、check1 复选框、combo1 下拉框）分别用 WinForms 和 WPF 实现。
// 控件事件以 JSON 行写到标准输出，测试据此判断操作是否真的生效，不依赖 DSH 自己的说法。
// 用 .NET Framework 自带的 csc 编译（C# 5 语法）。
using System;
using System.Text;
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

    [STAThread]
    static int Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        string mode = args.Length > 0 ? args[0] : "forms";
        string title = args.Length > 1 ? args[1] : "dsh-cua fixture";
        int x = args.Length > 2 ? int.Parse(args[2]) : 120;
        int y = args.Length > 3 ? int.Parse(args[3]) : 120;
        if (mode == "wpf") WpfFixture.Run(title, x, y);
        else FormsFixture.Run(title, x, y);
        return 0;
    }
}

static class FormsFixture
{
    internal static void Run(string title, int x, int y)
    {
        Application.EnableVisualStyles();
        var form = new Form();
        form.Text = title;
        form.StartPosition = FormStartPosition.Manual;
        form.Left = x; form.Top = y; form.Width = 520; form.Height = 360;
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
        form.Shown += delegate { Fixture.Emit("ready", "forms", "Shown"); };
        Application.Run(form);
    }
}

static class WpfFixture
{
    internal static void Run(string title, int x, int y)
    {
        var window = new System.Windows.Window();
        window.Title = title;
        window.WindowStartupLocation = System.Windows.WindowStartupLocation.Manual;
        window.Left = x; window.Top = y; window.Width = 520; window.Height = 360;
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
