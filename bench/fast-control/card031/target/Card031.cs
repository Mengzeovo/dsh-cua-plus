using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;

// One process, one window, one fresh JSONL file. The clock edge carries no form data.
sealed class Card031 : Form
{
    const int DelayMs = 3000;
    readonly string taskId, scenario, delaySignal;
    double? delayStartedAt;
    readonly int pid = Process.GetCurrentProcess().Id;
    readonly TextWriter log;
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    readonly Stopwatch clock = new Stopwatch();
    readonly TextBox number, note;
    readonly Label result = new Label();
    TextBox title;
    int seq;

    protected override bool ShowWithoutActivation { get { return true; } }

    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length != 3 || !Regex.IsMatch(args[0], @"\A[A-Za-z0-9_-]{1,64}\z") ||
            (args[1] != "clear" && args[1] != "delayed")) return 2;
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
        Application.EnableVisualStyles();
        try
        {
            using (var file = new FileStream(args[2], FileMode.CreateNew, FileAccess.Write, FileShare.Read))
            using (var writer = new StreamWriter(file, new UTF8Encoding(false)) { AutoFlush = true })
            using (var card = new Card031(args[0], args[1], writer, args[2] + ".start"))
                Application.Run(card);
            return 0;
        }
        catch (IOException) { return 3; }
        catch (UnauthorizedAccessException) { return 3; }
    }

    Card031(string id, string mode, TextWriter writer, string signal)
    {
        taskId = id;
        scenario = mode;
        delaySignal = signal;
        log = writer;
        Text = AccessibleName = "Card031-" + taskId;
        FormBorderStyle = FormBorderStyle.None;
        ControlBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(720, 218);
        number = AddEdit("编号", 18);
        note = AddEdit("备注", 56);
        if (mode == "clear") title = AddEdit("标题", 94);

        var button = new Button { Name = "确认", AccessibleName = "确认", Text = "确认" };
        button.SetBounds(90, 130, 110, 32);
        button.Click += Confirm;
        Controls.Add(button);
        result.SetBounds(20, 178, 680, 30);
        Controls.Add(result);
        Shown += BeginCard;
        FormClosed += delegate { Emit("closed"); };
    }

    TextBox AddEdit(string field, int y)
    {
        var label = new Label { Text = field, AccessibleName = field };
        label.SetBounds(20, y + 3, 68, 24);
        Controls.Add(label);
        var box = new TextBox { Name = field, AccessibleName = field };
        box.SetBounds(90, y, 610, 24);
        box.TextChanged += delegate { Emit("write", box.AccessibleName, box.Text); };
        Controls.Add(box);
        return box;
    }

    void BeginCard(object sender, EventArgs args)
    {
        clock.Start();
        Emit("shown");
        if (scenario == "clear") { Emit("ready"); return; }

        // Cold binding can exceed three seconds. Wait for the common business boundary,
        // then measure the entire delay here, never against a timestamp from the driver.
        var timer = new Timer { Interval = 25 };
        FormClosed += delegate { timer.Dispose(); };
        timer.Tick += delegate {
            if (!delayStartedAt.HasValue) {
                if (!File.Exists(delaySignal)) return;
                delayStartedAt = clock.Elapsed.TotalMilliseconds;
            }
            timer.Stop();
            double remaining = DelayMs - (clock.Elapsed.TotalMilliseconds - delayStartedAt.Value);
            if (remaining > 0) { timer.Interval = (int)Math.Ceiling(remaining); timer.Start(); return; }
            title = AddEdit("标题", 94);
            Emit("ready");
        };
        timer.Start();
    }

    void Confirm(object sender, EventArgs args)
    {
        Emit("confirm", button: ((Button)sender).AccessibleName);
        if (title == null || number.Text != "R031-01-" + taskId || note.Text != "N031-02-" + taskId ||
            title.Text != "T031-03-" + taskId) return;
        result.Text = result.AccessibleName = "OK-R031-" + taskId;
        Emit("receipt", value: result.Text);
    }

    void Emit(string kind, string field = null, string value = null, string button = null)
    {
        // Snapshot actual controls synchronously, including on every click and at close.
        var row = new Dictionary<string, object> {
            { "kind", kind }, { "seq", ++seq }, { "at", kind == "shown" ? 0 : clock.Elapsed.TotalMilliseconds },
            { "taskId", taskId }, { "scenario", scenario }, { "pid", pid },
            { "windowId", Handle.ToInt64().ToString(CultureInfo.InvariantCulture) },
            { "fields", new { 编号 = number.Text, 备注 = note.Text, 标题 = title == null ? null : title.Text } },
            { "receipt", result.Text.Length == 0 ? null : result.Text }
        };
        if (kind == "ready" && delayStartedAt.HasValue) row.Add("delayStartedAt", delayStartedAt.Value);
        if (field != null) row.Add("field", field);
        if (value != null) row.Add("value", value);
        if (button != null) row.Add("button", button);
        log.WriteLine(json.Serialize(row));
    }
}
