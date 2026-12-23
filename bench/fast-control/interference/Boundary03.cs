// 仅编译进一次性临时导出目录：对 Win32.PostMessage 做纯被动只读 tap，绝不拒投、不改参数、不调 Take 清通知。
using System;
using System.IO;
using System.Text.Json;

namespace DeepSeek.Cua.Windows
{
    internal static class Boundary03
    {
        private static readonly object Gate = new object();

        internal static bool Post(nint recipient, uint message, nuint flags, nint data)
        {
            bool posted = Win32.PostMessage(recipient, message, flags, data);
            var entry = new {
                recipient = recipient.ToInt64(),
                message = (ulong)message,
                flags = (ulong)flags,
                data = (long)data,
                posted,
                wall = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                tick = (long)DesktopActivity.GetTickCount64(),
            };
            string line = JsonSerializer.Serialize(entry);
            lock (Gate) { File.AppendAllText((Environment.GetEnvironmentVariable("DSH_D3_POST_TRACE") ?? Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "native-posts.jsonl")), line + "\n"); }
            return posted;
        }
    }
}