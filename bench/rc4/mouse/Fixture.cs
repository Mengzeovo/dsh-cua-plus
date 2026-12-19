// Passive WinForms receiver. Do not call SetCapture or move the real pointer.
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

sealed class Fixture : IMessageFilter
{
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern short GetKeyState(int key);
    readonly Form main = new Form();
    sealed class Passive : Form { protected override bool ShowWithoutActivation { get { return true; } } }
    readonly Form sibling = new Passive();
    int sequence;
    bool dispatch;
    readonly Label output = new Label { Name = "effects", Left = 20, Top = 119, Width = 490 };
    bool shift, dragging, pressed;
    int chords, clicks, drags;
    string typed = "";
    void Render() { output.Text = "Chords " + chords + " Text [" + typed + "] Clicks " + clicks + " Drags " + drags; }

    sealed class Pad : Control
    {
        protected override CreateParams CreateParams
        {
            get { var p = base.CreateParams; if (useDoubles) p.ClassStyle |= 8; return p; } // CS_DBLCLKS
        }
        readonly bool useDoubles;
        public Pad(string name, int x, bool doubleClicks = false)
        {
            useDoubles = doubleClicks;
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
            "\",\"f9\":" + (GetKeyState(120) < 0 ? 1 : 0) +
            ",\"mask\":" + mask + ",\"x\":" + (x + origin.X) + ",\"y\":" + (y + origin.Y) + "}");
        Console.Out.Flush();
    }

    public bool PreFilterMessage(ref Message m)
    {
        var c = Control.FromHandle(m.HWnd);
        if (c == null) return false;
        if (m.Msg == 0x102 && output.Parent != null)
        {
            Emit("Char", ((int)m.WParam).ToString(), c);
            typed += (char)(int)m.WParam;
            Render();
            return true;
        }
        if (m.Msg == 0x100 || m.Msg == 0x101)
        {
            int vk = (int)m.WParam;
            string key = vk == 17 ? "ctrl" : vk == 16 ? "shift" : vk == 120 ? "f9" : vk == 119 ? "f8" : vk == 13 ?
                ((m.LParam.ToInt64() & (1 << 24)) == 0 ? "enter" : "kp_enter") : "unexpected";
            if (output.Parent != null)
            {
                if (vk == 16) shift = m.Msg == 0x100;
                if (vk == 120 && shift && m.Msg == 0x100) { chords++; Render(); }
            }
            Emit("Key", key + (m.Msg == 0x100 ? ":down" : ":up"), c);
            return true;
        }
        if (m.Msg >= 0x200 && m.Msg <= 0x209)
        {
            int n = m.Msg - 0x201;
            string value = n < 0 ? "move" : new[] { "left", "right", "middle" }[n / 3] +
                new[] { ":down", ":up", ":double" }[n % 3];
            Emit("Mouse", value, c, (int)m.WParam, (short)m.LParam.ToInt64(), (short)(m.LParam.ToInt64() >> 16));
            if (output.Parent != null && c is Pad)
            {
                if (value == "left:down") { pressed = true; dragging = false; }
                if (value == "move" && pressed && ((int)m.WParam & 1) != 0) dragging = true;
                if (value == "left:up" && pressed)
                {
                    if (dragging) drags++; else clicks++;
                    pressed = false;
                    Render();
                }
            }
            if (dispatch && ((c.Name == "origin" && value == "right:down") || (c.Name == "outside" && value == "middle:up")))
            {
                // A live control retires itself independently, while a release is in flight.
                var retire = new Timer { Interval = 5500 };
                retire.Tick += delegate {
                    retire.Dispose();
                    Emit("Retiring", c.Name, c);
                    c.Dispose();
                    Emit("Retired", c.Name, main);
                };
                retire.Start();
            }
            return c is Pad;
        }
        return false;
    }

    Fixture(string title, bool mixed, bool probe)
    {
        main.Text = title;
        main.StartPosition = FormStartPosition.Manual;
        main.SetBounds(50, 60, 585, 210);
        var a = new Pad("origin", 20, probe);
        var b = new Pad("outside", 235);
        main.Controls.AddRange(new Control[] { a, b });
        dispatch = probe;
        bool gesture = title.StartsWith("dsh-cua gesture ");
        if (gesture) { main.Controls.Add(output); Render(); }
        if (dispatch || gesture)
        {
            int submitted = 0;
            var submit = new Button { Name = "submit", Text = "Submitted 0", Left = 420, Top = 30, Width = 125 };
            submit.Click += delegate { submit.Text = "Submitted " + (++submitted); Emit("Click", submitted.ToString(), submit); };
            main.Controls.Add(submit);
            main.AcceptButton = submit; // The message filter deliberately consumes Enter before normal handling.
        }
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
        if (args.Length != 6 || (args[0] != "mouse" && args[0] != "mixed" && args[0] != "dispatch" && args[0] != "gesture")) return;
        SetProcessDPIAware();
        Application.EnableVisualStyles();
        var f = new Fixture(args[1], args[0] == "mixed", args[0] == "dispatch");
        Application.AddMessageFilter(f);
        Application.Run(f.main);
    }
}
