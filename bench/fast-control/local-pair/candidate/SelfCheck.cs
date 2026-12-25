// User-started self-test. Only handles captured from this instance; no desktop discovery or remote commands.
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;
using System.Security.Cryptography;
using System.Text.Json;
using System.Windows.Automation;
using Forms = System.Windows.Forms;

static partial class Trial
{
    static readonly CancellationTokenSource abort = new();
    static volatile bool sending;
    static bool started, confirmationVerified;
    static ReceiptButton confirm = null!;
    static volatile bool confirmArmed;
    static int confirmations;
    static void CancelCandidate() => abort.Cancel();

    static void Require(bool ok, string code)
    {
        if (!ok) throw new InvalidOperationException(code);
    }

    static void VerifyOwn(nint front, nint root, nint edit)
    {
        abort.Token.ThrowIfCancellationRequested();
        bool Local(nint hwnd) => hwnd != 0 && Win32.GetWindowThreadProcessId(hwnd, out uint pid) != 0
            && pid == Win32.GetCurrentProcessId() && Win32.IsWindowVisible(hwnd);
        Require(Local(front) && Local(root) && Local(edit) && Win32.IsChild(root, edit)
            && front != root && Win32.GetForegroundWindow() == front, "ownership");
    }

    // Bind both the actual window and the exact child HWND, as well as the UIA identity.
    static ComUiaElement InspectB(RequestContext context, SnapshotResources owned, nint front, nint root, nint edit, nint buttonHandle, bool after)
    {
        DesktopSession.RequireInteractive();
        VerifyOwn(front, root, edit);
        var client = ComUiaClient.Current;
        ComUiaElement Track(nint p)
        {
            var e = new ComUiaElement(p);
            owned.Track(e);
            return e;
        }
        ComUiaElement? Child(nint p) => p == 0 ? null : Track(p);
        var nodes = new Dictionary<ComUiaElement, AccessibilityNode>();
        var adapter = new AccessibilityTreeAdapter<ComUiaElement>(
            strategy => Track(context.Ax(() => client.ElementFromHandleBuildCache(root, strategy))),
            () => Win32.GetForegroundWindow() == front,
            (ComUiaElement e, out IReadOnlyList<ComUiaElement>? children) => e.TryGetCachedChildren(owned, out children),
            e => Child(context.Ax(() => client.FirstChildBuildCache(e.RawPtr))),
            e => Child(context.Ax(() => client.NextSiblingBuildCache(e.RawPtr))),
            e => e.TryGetCachedRuntimeId(), e => e.GetLiveRuntimeId(context),
            e => nodes[e] = e.ReadNode(context),
            error => error is ElementNotAvailableException, () => VerifyOwn(front, root, edit));
        var matches = new List<ComUiaElement>();
        var buttons = new List<ComUiaElement>();
        string Runtime(nint hwnd) => AccessibilityTreeRead.RequireRuntimeId([42, unchecked((int)hwnd)]);
        var result = AccessibilityTreeRead.Walk(adapter, 40, 25, false, true, _ => { }, (id, e, _) =>
        {
            var node = nodes[e];
            if (node.AutomationId == ButtonId)
            {
                Require(id == Runtime(buttonHandle) && node.ControlType == "Button" && node.Enabled == true
                    && node.Name is ButtonId or Caption && node.Focused == false && node.Patterns.Contains("Invoke"), "button");
                buttons.Add(e);
                return;
            }
            if (node.ControlType != "Edit" && node.AutomationId != "localPairB") return;
            Require(id == Runtime(edit) && node.ControlType == "Edit" && node.AutomationId == "localPairB"
                && node.Name == "localPairB" && node.Enabled == true && node.Focused == false, "identity");
            Require(node.Patterns.Contains("Value") && node.Patterns.Contains("Text") && node.HasSelection, "patterns");
            Require(node.HasValue && node.Value == (after ? Expected : "")
                && node.ValueWritable == (after ? "false" : "true"), "value");
            if (!after) Require(node.Selection == new TextMatch(0, 0), "empty-range");
            matches.Add(e);
        });
        Require(result.RootRuntimeId == Runtime(root) && !result.Truncated && !result.HasUnreadableElements
            && matches.Count == 1 && buttons.Count == 1, "tree");
        VerifyOwn(front, root, edit); VerifyOwn(front, root, buttonHandle);
        return after ? buttons[0] : matches[0];
    }

    static async void RunCandidate()
    {
        if (started || closing || phase != "ready" || !CheckA()) return;
        started = true;
        string stage = "setup";
        try
        {
            var front = a.Handle; var root = b.Handle; var edit = field.Handle; var buttonHandle = confirm.Handle;
            uint uiThread = Win32.GetCurrentThreadId();
            confirm.HandleDestroyed += delegate { if (!closing && Measuring) Stop("按钮已失效", "button-destroyed"); };
            using var file = File.OpenRead(Forms.Application.ExecutablePath);
            using var hash = SHA256.Create();
            string image = BitConverter.ToString(hash.ComputeHash(file)).Replace("-", "");
            using var audit = new StreamWriter(new FileStream(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,
                "candidate.jsonl"), FileMode.CreateNew, FileAccess.Write, FileShare.Read)) { AutoFlush = true };
            await using var mta = new MtaDispatcher();
            stage = "client-focus";
            bool autoFocusBefore = await mta.Invoke(() =>
            {
                DesktopSession.RequireInteractive();
                VerifyOwn(front, root, edit);
                return ComUiaClient.Current.InitialAutoSetFocus;
            }, abort.Token);
            bool autoFocus = await mta.Invoke(ComUiaClient.RequirePairFocusOff, abort.Token);
            void Mark(string step, bool? pointerUnchanged = null)
            {
                if (!mta.IsCurrentThread) Require(CheckA() && !signals.Touched && signals.Activations == 0, "foreground");
                VerifyOwn(front, root, edit);
                audit.WriteLine(JsonSerializer.Serialize(new { step, image, ms = Clock.ElapsedMilliseconds, samples, writes,
                    phase, confirmations, foregroundA = GetForegroundWindow() == front, activations = signals.Activations, mouse = signals.Touched,
                    autoFocusBefore, autoFocus, pointerUnchanged }));
            }
            var config = new NativeConfig(1048576, 1048576, 4000, 0, 5000, 10000, 1000, 25, 5000, 50,
                new InputGapConfig(null, new(1000, 4000, InputEvents.Keyboard), new(500, 1000, InputEvents.All)));
            // This process has no input worker, clipboard worker or system input path.
            var ctx = new RequestContext(config, abort.Token, mta, null!, _ => CancelCandidate(),
                new HeldInputs(_ => throw new InvalidOperationException("no-input")), null!);
            using var leases = new SnapshotResources(mta.EnqueueRelease, trackCom: true);
            using var payload = JsonDocument.Parse("\"PAIR-OK\"");
            stage = "tree-before";
            Mark("read-start");
            var target = await mta.Invoke(() => InspectB(ctx, leases, front, root, edit, buttonHandle, false), abort.Token);
            Mark("empty-edit-verified");
            stage = "settle";
            int sinceRead = samples;
            await Task.Delay(400, abort.Token);
            Require(phase == "ready" && samples >= sinceRead + 3 && writes == 0 && !field.ReadOnly && field.TextLength == 0, "not-ready");
            stage = "prepare";
            var set = await mta.Invoke(() => target.ResolveSetValue(payload.RootElement, ctx), abort.Token);
            Mark("write-check");
            stage = "single-write";
            await mta.Invoke(() =>
            {
                DesktopSession.RequireInteractive();
                VerifyOwn(front, root, edit);
                target.OnPairWrite = observed =>
                {
                    autoFocus = observed;
                    Mark("set-value-enter");
                    VerifyOwn(front, root, edit);
                };
                sending = true;
                try { set(); } finally { sending = false; }
                VerifyOwn(front, root, edit);
                return true;
            }, abort.Token);
            Require(phase == "received" && writes == 1 && exact && field.ReadOnly, "not-received");
            Mark("returned");
            await Task.Delay(400, abort.Token);
            stage = "tree-after";
            var button = await mta.Invoke(() =>
            {
                autoFocus = ComUiaClient.RequirePairFocusOff();
                return InspectB(ctx, leases, front, root, edit, buttonHandle, true);
            }, abort.Token);
            Mark("read-back-verified");
            Require(phase == "received" && writes == 1 && confirmations == 0 && field.Text == Expected && field.ReadOnly, "not-received");
            stage = "bm-click";
            Require(confirm.Parent == b && confirm.IsHandleCreated && confirm.Handle == buttonHandle && confirm.Enabled
                && confirm.Visible && confirm.Name == ButtonId && confirm.Text == Caption
                && !confirm.Interrupted && confirm.Messages == 0, "button");
            bool samePointer = await mta.Invoke(() =>
            {
                DesktopSession.RequireInteractive();
                VerifyOwn(front, root, buttonHandle);
                Require(button.GetLiveRuntimeId(ctx) is [42, var id] && id == unchecked((int)buttonHandle), "button");
                autoFocus = ComUiaClient.RequirePairFocusOff();
                VerifyOwn(front, root, edit);
                VerifyOwn(front, root, buttonHandle);
                const uint GaRoot = 2, AbortIfHung = 2, ErrorOnExit = 0x20;
                Require(Win32.GetCurrentThreadId() != uiThread && Win32.GetAncestor(buttonHandle, GaRoot) == root
                    && Win32.GetWindowThreadProcessId(buttonHandle, out uint pid) == uiThread && pid == Win32.GetCurrentProcessId()
                    && IsWindowEnabled(root) && IsWindowEnabled(buttonHandle), "button");
                Mark("bm-click-enter");
                Require(Win32.GetCursorPos(out var before), "pointer");
                confirmArmed = true;
                try
                {
                    VerifyOwn(front, root, buttonHandle);
                    // BM_CLICK has no useful LRESULT. Failure/timeout is indeterminate: never retry.
                    Require(SendMessageTimeoutW(buttonHandle, BmClick, 0, 0, AbortIfHung | ErrorOnExit, 1000, out _) != 0,
                        "delivery-unknown");
                }
                finally { confirmArmed = false; }
                VerifyOwn(front, root, buttonHandle);
                return Win32.GetCursorPos(out var after) && before.X == after.X && before.Y == after.Y;
            }, abort.Token);
            Mark("bm-click-returned", samePointer);
            Require(samePointer, "pointer");
            Require(phase == "confirmed" && confirmations == 1 && clickInMessage && confirm.Messages == 1
                && writes == 1 && field.ReadOnly && field.Text == Expected, "not-confirmed");
            Mark("click-verified");
            confirmationVerified = true;
        }
        catch (Exception ex)
        {
            if (closing || phase == "stopped") return;
            string reason = ex is InvalidOperationException && new[] { "identity", "patterns", "value", "empty-range",
                "tree", "foreground", "ownership", "not-ready", "not-received", "button", "not-confirmed",
                "delivery-unknown", "pointer" }.Contains(ex.Message)
                ? ex.Message : ex.GetType().Name;
            Stop("本轮未完成", stage + "-" + reason);
        }
    }
}
