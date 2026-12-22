// C# 5, .NET Framework 4.8. Only the scene's own WinForms window changes size.
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

static class Fixture
{
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out RECT r, int size);
    struct RECT { public int Left, Top, Right, Bottom; }

    // All values are fixed labels, button names or comma-separated numbers.
    static void Emit(string field, string value)
    {
        Console.WriteLine("{\"field\":\"" + field + "\",\"value\":\"" + value + "\",\"t\":" +
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + "}");
        Console.Out.Flush();
    }

    static void Frame(Form form, string field)
    {
        RECT r;
        if (DwmGetWindowAttribute(form.Handle, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0)
            throw new InvalidOperationException("No visible frame");
        Emit(field, String.Join(",", form.Handle, r.Left, r.Top, r.Right-r.Left, r.Bottom-r.Top, GetDpiForWindow(form.Handle)));
    }

    static Rectangle Mark(Panel canvas)
    {
        return new Rectangle(canvas.Width * 3 / 4 - 20, canvas.Height * 2 / 3 - 20, 40, 40);
    }

    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length != 6) return 1;
        string mode = args[0];
        if (mode != "dpi-legacy" && mode != "dpi-change" && mode != "forms-dpi" && mode != "drag") return 2;
        if (mode != "dpi-legacy" && !SetProcessDPIAware()) return 3;
        Application.EnableVisualStyles();
        var form = new Form { Text = args[1], StartPosition = FormStartPosition.Manual, AutoScaleMode = AutoScaleMode.None };
        form.SetBounds(int.Parse(args[2]), int.Parse(args[3]), int.Parse(args[4]), int.Parse(args[5]));
        var canvas = new Panel { Name = "canvas1", AccessibleName = "DPI canvas", Dock = DockStyle.Fill, BackColor = Color.White };
        form.Controls.Add(canvas);
        canvas.Paint += (s,e) => {
            e.Graphics.FillRectangle(Brushes.Magenta, Mark(canvas));
            e.Graphics.DrawString(form.Text, form.Font, Brushes.Black, 16, 70);
        };
        canvas.Resize += delegate { canvas.Invalidate(); };
        bool held = false, resizing = false;
        int moves = 0, hits = 0;
        canvas.MouseDown += (s,e) => {
            held = mode == "drag" || Mark(canvas).Contains(e.Location); moves = 0;
            var p = canvas.PointToScreen(e.Location);
            Emit("down", mode == "drag" ? p.X + "," + p.Y : e.Button.ToString());
        };
        canvas.MouseMove += delegate { if (held) moves++; };
        canvas.MouseUp += (s,e) => {
            if (mode == "drag") {
                var p = canvas.PointToScreen(e.Location);
                Emit("moves", moves.ToString());
                Emit("up", p.X + "," + p.Y);
            } else {
                Emit("up", e.Button.ToString());
                if (held && Mark(canvas).Contains(e.Location)) Emit("hit", (++hits).ToString());
                else Emit("miss", e.X + "," + e.Y);
            }
            held = false;
        };
        if (mode == "forms-dpi") canvas.Controls.Add(new TextBox { Name = "text1", Left = 20, Top = 20, Text = mode });
        if (mode == "dpi-change") {
            var button = new Button { Name = "resize", Text = "Resize", Left = 12, Top = 12, Width = 128, Height = 44 };
            canvas.Controls.Add(button);
            var timer = new Timer { Interval = 16 };
            int ticks = 0;
            button.Click += delegate { Emit("invoke", "resize"); resizing = true; timer.Start(); };
            timer.Tick += delegate {
                if (++ticks <= 360) { form.Width += 1; return; }
                timer.Stop(); resizing = false; Frame(form, "settled");
            };
        }
        form.Shown += delegate {
            Frame(form, "frame");
            if (mode == "forms-dpi" || mode == "drag") Emit("outer", String.Join(",", form.Left, form.Top, form.Width, form.Height));
            form.SizeChanged += delegate { Emit(resizing ? "size" : "unexpectedSize", form.Width.ToString()); };
            form.LocationChanged += delegate { Emit("unexpectedMove", form.Left + "," + form.Top); };
            Emit("ready", mode);
        };
        Application.Run(form);
        return 0;
    }
}
