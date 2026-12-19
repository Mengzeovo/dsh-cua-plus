// Passive WinForms receiver. Do not call SetCapture or move the real pointer.
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

sealed class Fixture : IMessageFilter
{
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    readonly Form main = new Form();
    sealed class Passive : Form { protected override bool ShowWithoutActivation { get { return true; } } }
    readonly Form sibling = new Passive();
    int sequence;

    sealed class Pad : Control
    {
        public Pad(string name, int x)
        {
            Name = AccessibleName = name;
            SetBounds(x, 20, 160, 92);
            AccessibleRole = AccessibleRole.Pane;
            BackColor = x < 100 ? Color.LightBlue : Color.LightGreen;
            TabStop = true;
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            e.Graphics.DrawString(Name, Font, Brushes.Black, 10, 10);
        }
    }

    void Emit(string via, string value, Control c, int mask = 0, int x = 0, int y = 0)
    {
        var pos = Cursor.Position;
        var origin = c.PointToScreen(Point.Empty);
        Console.WriteLine("{\"seq\":" + (++sequence) + ",\"field\":\"" + (via == "Shown" ? "ready" : c.Name) +
            "\",\"via\":\"" + via + "\",\"value\":\"" + value + "\",\"hwnd\":\"" + c.Handle.ToInt64() +
            "\",\"window\":\"" + c.FindForm().Handle.ToInt64() + "\",\"pointer\":\"" + pos.X + ":" + pos.Y +
            "\",\"mask\":" + mask + ",\"x\":" + (x + origin.X) + ",\"y\":" + (y + origin.Y) + "}");
        Console.Out.Flush();
    }

    public bool PreFilterMessage(ref Message m)
    {
        var c = Control.FromHandle(m.HWnd);
        if (c == null) return false;
        if (m.Msg == 0x100 || m.Msg == 0x101)
        {
            int vk = (int)m.WParam;
            string key = vk == 120 ? "f9" : vk == 119 ? "f8" : vk == 13 ?
                ((m.LParam.ToInt64() & (1 << 24)) == 0 ? "enter" : "kp_enter") : "unexpected";
            Emit("Key", key + (m.Msg == 0x100 ? ":down" : ":up"), c);
            return true;
        }
        if (m.Msg >= 0x200 && m.Msg <= 0x209)
        {
            int n = m.Msg - 0x201;
            string value = n < 0 ? "move" : new[] { "left", "right", "middle" }[n / 3] +
                new[] { ":down", ":up", ":double" }[n % 3];
            Emit("Mouse", value, c, (int)m.WParam, (short)m.LParam.ToInt64(), (short)(m.LParam.ToInt64() >> 16));
            return c is Pad;
        }
        return false;
    }

    Fixture(string title, bool mixed)
    {
        main.Text = title;
        main.StartPosition = FormStartPosition.Manual;
        main.SetBounds(50, 60, 585, 210);
        var a = new Pad("origin", 20);
        var b = new Pad("outside", 235);
        main.Controls.AddRange(new Control[] { a, b });
        if (mixed)
        {
            sibling.Text = "Peer " + title.Substring(title.Length - 6);
            sibling.StartPosition = FormStartPosition.Manual;
            sibling.SetBounds(50, 300, 480, 200);
            var other = new Pad("other", 20);
            sibling.Controls.Add(other);
            var rebuild = new Button { Name = "rebuild", Text = "Rebuild outside", Left = 420, Top = 30, Width = 125 };
            rebuild.Click += delegate {
                b.Dispose();
                b = new Pad("outside", 235);
                main.Controls.Add(b);
                Emit("Rebuilt", "ready", b);
            };
            main.Controls.Add(rebuild);
            main.Shown += delegate {
                sibling.Show();
                Emit("Sibling", sibling.Text, other);
            };
        }
        main.Shown += delegate {
            Emit("Control", "ready", a);
            Emit("Control", "ready", b);
            Emit("Shown", "mouse", main);
        };
    }

    [STAThread] static void Main(string[] args)
    {
        if (args.Length != 6 || (args[0] != "mouse" && args[0] != "mixed")) return;
        SetProcessDPIAware();
        Application.EnableVisualStyles();
        var f = new Fixture(args[1], args[0] == "mixed");
        Application.AddMessageFilter(f);
        Application.Run(f.main);
    }
}
