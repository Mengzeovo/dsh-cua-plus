// Test-only windows. All edits and lifecycle changes require real control actions.
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

sealed class RecipientFixture : IMessageFilter
{
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    sealed class Sibling : Form { protected override bool ShowWithoutActivation { get { return true; } } }
    readonly Form main = new Form(), sibling = new Sibling();
    readonly Label marker = new Label { Left = 20, Top = 10, AutoSize = true };
    readonly TextBox first;
    readonly Panel slot;
    TextBox second, moved;
    int sequence;

    Panel Slot(string name, int top)
    {
        var host = new Panel { Left = 95, Top = top, Width = 245, Height = 20, Name = name + "Target",
            AccessibleName = name + " target", TabIndex = top };
        main.Controls.Add(new Label { Text = name, Left = 20, Top = top + 3, AutoSize = true });
        main.Controls.Add(host);
        return host;
    }

    TextBox Edit(Panel host, string name)
    {
        var box = new TextBox { Name = name, AccessibleName = name, Width = host.Width };
        host.Height = box.Height;
        box.MouseDown += delegate { Emit("MouseDown", name, name, box.Handle, main); };
        box.GotFocus += delegate {
            marker.Text = "Focus: " + name;
            box.BackColor = Color.LightCyan;
            Emit("GotFocus", "focus", name, box.Handle, box.FindForm());
        };
        box.LostFocus += delegate {
            marker.Text = "Focus: none";
            box.BackColor = Color.White;
            Emit("LostFocus", "focus", "none", box.Handle, box.FindForm());
        };
        box.TextChanged += delegate {
            // Never log arbitrary input. Only the two-character marker and its prefix are expected.
            var value = box.Text == "k4" || box.Text == "k" ? box.Text : "unexpected";
            Emit("TextChanged", name, value, box.Handle, box.FindForm());
        };
        host.Controls.Add(box);
        return box;
    }

    void Button(string name, int left, Action action)
    {
        var button = new Button { Name = name, Text = name, Left = left, Top = 144, Width = 90, TabIndex = 200 + left };
        button.Click += delegate { action(); Emit("Click", "action", name, button.Handle, main); };
        main.Controls.Add(button);
    }

    void Destroy()
    {
        var handle = second.Handle;
        second.Dispose();
        second = null;
        Emit("Destroyed", "text2", "disposed", handle, main);
    }
    void Restore()
    {
        if (second != null) throw new InvalidOperationException();
        second = Edit(slot, "text2");
        Emit("Created", "text2", "ready", second.Handle, main);
    }
    void Move()
    {
        moved = second;
        second = null;
        sibling.Controls.Add(moved);
        Emit("Moved", "text2", "moved", moved.Handle, moved.FindForm());
    }

    RecipientFixture(string title)
    {
        main.Text = title;
        sibling.Text = "Sibling " + title.Substring(title.Length - 6);
        main.StartPosition = sibling.StartPosition = FormStartPosition.Manual;
        main.SetBounds(60, 60, 560, 235);
        sibling.SetBounds(60, 315, 440, 140);
        main.Controls.Add(marker);
        first = Edit(Slot("text1", 44), "text1");
        slot = Slot("text2", 92);
        second = Edit(slot, "text2");
        Button("destroy", 20, Destroy);
        Button("restore", 120, Restore);
        Button("rebuild", 220, delegate { Destroy(); Restore(); });
        Button("move", 320, Move);
        main.Shown += delegate {
            sibling.Show();
            Emit("Control", "text1", "ready", first.Handle, main);
            Emit("Control", "text2", "ready", second.Handle, main);
            Emit("Sibling", "sibling", sibling.Text, sibling.Handle, sibling);
            Emit("Shown", "ready", "recipient", main.Handle, main);
        };
    }

    void Emit(string via, string field, string value, IntPtr hwnd, Form window)
    {
        string focus = first != null && first.Focused ? "text1" : second != null && second.Focused ? "text2" : "none";
        Console.WriteLine("{\"seq\":" + (++sequence) + ",\"field\":\"" + field + "\",\"value\":\"" + value +
            "\",\"via\":\"" + via + "\",\"focus\":\"" + focus + "\",\"hwnd\":\"" + hwnd.ToInt64() +
            "\",\"window\":\"" + (window == null ? 0 : window.Handle.ToInt64()) + "\"}");
        Console.Out.Flush();
    }

    public bool PreFilterMessage(ref Message m)
    {
        if ((m.Msg != 0x100 && m.Msg != 0x101) || (int)m.WParam != 119) return false;
        var target = Control.FromHandle(m.HWnd);
        var name = target == first ? "text1" : target != null && target == second ? "text2" : "other";
        var value = name + ":119:" + (m.Msg == 0x100 ? "down:" : "up:") + ((m.LParam.ToInt64() >> 24) & 1);
        Emit("WindowMessage", "key", value, m.HWnd, target == null ? null : target.FindForm());
        return false;
    }

    [STAThread] static void Main(string[] args)
    {
        if (args.Length != 6 || args[0] != "recipient") return;
        SetProcessDPIAware();
        Application.EnableVisualStyles();
        var fixture = new RecipientFixture(args[1]);
        Application.AddMessageFilter(fixture);
        Application.Run(fixture.main);
    }
}
