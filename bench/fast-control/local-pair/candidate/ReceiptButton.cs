// This project tests its own WinForms control only. No arbitrary handle, message or fallback.
using DeepSeek.Cua.Windows;
using System.Runtime.InteropServices;
using Forms = System.Windows.Forms;

static partial class Trial
{
    const int BmClick = 0x00F5;
    const string ButtonId = "localConfirmB", Caption = "测试确认（勿点）";
    static bool clickInMessage;

    sealed class ReceiptButton : Forms.Button
    {
        public int Messages { get; private set; }
        public long? MessageMs { get; private set; }
        public long? FocusMs { get; private set; }
        public long? DownMs { get; private set; }
        public long? UpMs { get; private set; }
        public bool Interrupted => FocusMs.HasValue || DownMs.HasValue || UpMs.HasValue || Messages > 1;
        public bool InMessage { get; private set; }

        // Observe only. In particular, never manufacture Click or a parent notification.
        protected override void WndProc(ref Forms.Message m)
        {
            switch (m.Msg)
            {
                case 0x0007: FocusMs ??= Clock.ElapsedMilliseconds; break; // WM_SETFOCUS
                case 0x0201: DownMs ??= Clock.ElapsedMilliseconds; break;
                case 0x0202: UpMs ??= Clock.ElapsedMilliseconds; break;
                case BmClick:
                    Messages++;
                    MessageMs ??= Clock.ElapsedMilliseconds;
                    InMessage = true;
                    try { base.WndProc(ref m); } finally { InMessage = false; }
                    return;
            }
            base.WndProc(ref m);
        }
    }

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool IsWindowEnabled(nint window);

    [DllImport("user32.dll", ExactSpelling = true)]
    static extern nint SendMessageTimeoutW(nint window, uint msg, nuint wParam, nint lParam,
        uint flags, uint timeoutMs, out nuint result);
}
