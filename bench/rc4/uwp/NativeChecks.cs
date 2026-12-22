// Standalone native checks only. Do not start the provider or create windows.
using DeepSeek.Cua.Windows;

var cases = new (string WindowClass, bool Excluded)[]
{
    ("Windows.UI.Core.CoreWindow", true),
    ("windows.ui.core.corewindow", true),
    ("ApplicationFrameWindow", false),
    ("applicationframewindow", false),
};

foreach (var (windowClass, excluded) in cases)
{
    var actual = DesktopWindows.IsExcludedWindowClass(windowClass);
    Console.WriteLine($"{windowClass}: excluded={actual}, expected={excluded}");
    if (actual != excluded) Environment.ExitCode = 1;
}
