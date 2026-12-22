// Test-only WinForms message tap. No input synthesis or external hooks.
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

sealed class Fixture : IMessageFilter
{
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern short GetKeyState(int key);
    readonly Form window = new Form();
    readonly Label marker = new Label { Left = 22, Top = 13, AutoSize = true };
    readonly TextBox first, second;
    int sequence;

    TextBox Add(string name, int y)
    {
        // The edit fills the host. Clicking the host centre hits the real child, without a selection query.
        var box = new TextBox { Width = 260, Name = name, AccessibleName = name };
        var host = new Panel { Left = 98, Top = y, Width = box.Width, Height = box.Height,
            Name = name + "Target", AccessibleName = name + " target", TabIndex = y };
        host.Controls.Add(box);
        window.Controls.Add(new Label { Text = name, Left = 22, Top = y + 3, AutoSize = true });
        window.Controls.Add(host);
        box.MouseDown += delegate { Emit("click", name, "MouseDown", box.Handle); };
        box.GotFocus += delegate {
            marker.Text = "Focus: " + name;
            box.BackColor = Color.LightCyan;
            Emit("focus", name, "GotFocus", box.Handle);
        };
        box.LostFocus += delegate {
            marker.Text = "Focus: none";
            box.BackColor = Color.White;
            Emit("focus", "none", "LostFocus", box.Handle);
        };
        return box;
    }

    Fixture(string title)
    {
        window.Text = title;
        window.StartPosition = FormStartPosition.Manual;
        window.SetBounds(120, 120, 600, 210);
        window.Controls.Add(new Label { Left = 205, Top = 13, Text = title, AutoSize = true });
        window.Controls.Add(marker);
        first = Add("text1", 52);
        second = Add("text2", 105);
        window.Shown += delegate {
            Emit("text1", "ready", "Control", first.Handle);
            Emit("text2", "ready", "Control", second.Handle);
            Emit("ready", "keyboard", "Shown", window.Handle);
        };
    }

    // Only fixed names, integers and events from this thread reach stdout.
    void Emit(string field, string value, string via, IntPtr hwnd)
    {
        string focus = first.Focused ? first.Name : second.Focused ? second.Name : "none";
        Console.WriteLine("{\"seq\":" + (++sequence) + ",\"field\":\"" + field + "\",\"value\":\"" + value +
            "\",\"via\":\"" + via + "\",\"focus\":\"" + focus + "\",\"hwnd\":\"" + hwnd.ToInt64() +
            "\",\"window\":\"" + window.Handle.ToInt64() + "\"" +
            (via == "WindowMessage" ? ",\"enter\":" + (GetKeyState(13) < 0 ? 1 : 0) +
                ",\"shift\":" + (GetKeyState(16) < 0 ? 1 : 0) : "") + "}");
        Console.Out.Flush();
    }

    public bool PreFilterMessage(ref Message m)
    {
        if (m.Msg != 0x100 && m.Msg != 0x101) return false;
        int vk = (int)m.WParam;
        if (vk != 118 && vk != 119 && vk != 120 && vk != 13 && vk != 16) return false;
        string recipient = m.HWnd == first.Handle ? first.Name : m.HWnd == second.Handle ? second.Name : "other";
        string key = vk + (m.Msg == 0x100 ? ":down:" : ":up:") + ((m.LParam.ToInt64() >> 24) & 1);
        Emit("key", recipient + ":" + key, "WindowMessage", m.HWnd);
        return false;
    }

    [STAThread] static void Main(string[] args)
    {
        if (args.Length != 6 || args[0] != "keyboard") return;
        SetProcessDPIAware();
        Application.EnableVisualStyles();
        var fixture = new Fixture(args[1]);
        Application.AddMessageFilter(fixture);
        Application.Run(fixture.window);
    }
}
