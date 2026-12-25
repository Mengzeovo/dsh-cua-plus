// Compiled only into the isolated pair project. Observe the production client; never configure it.
namespace DeepSeek.Cua.Windows;

internal sealed partial class ComUiaClient
{
    internal static bool RequirePairFocusOff()
    {
        using var v2 = ComRawUia.QueryAutomation2(Current.automationPtr);
        bool observed = ComRawUia.ReadAutoSetFocus(v2.Value);
        if (observed) throw new InvalidOperationException("focus-enabled");
        return observed;
    }
}

internal sealed partial class ComUiaElement
{
    internal Action<bool>? OnPairWrite { get; set; }
    partial void BeforeValueWrite()
    {
        bool current = ComUiaClient.RequirePairFocusOff();
        var mark = OnPairWrite ?? throw new InvalidOperationException("unarmed-write");
        OnPairWrite = null;
        mark(current);
    }
}
