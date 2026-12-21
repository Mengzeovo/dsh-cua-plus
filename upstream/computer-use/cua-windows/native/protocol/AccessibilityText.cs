// Formatting owns no native references or snapshot element mappings.
using System.Globalization;
using System.Text;
using System.Text.Json;

namespace DeepSeek.Cua.Protocol;

public sealed record AccessibilityNode
{
    public required string ControlType { get; init; }
    public string Name { get; init; } = "";
    public string? HelpText { get; init; }
    public string? AutomationId { get; init; }
    public string? Value { get; init; }
    public string? Placeholder { get; init; }
    public bool HasValue { get; init; }
    public bool? Enabled { get; init; }
    public bool? Focused { get; init; }
    public bool? Selected { get; init; }
    public bool? Expanded { get; init; }
    public string? ValueWritable { get; init; }
    public bool? SelectionWritable { get; init; }
    public bool HasSelection { get; init; }
    public TextMatch? Selection { get; init; }
    public string? SelectedText { get; init; }
    public string[] Patterns { get; init; } = [];
    public (double X, double Y, double Width, double Height)? Bounds { get; init; }
}

public static class AccessibilityText
{
    private static readonly string[] IndentCache = Enumerable.Range(0, 64).Select(i => new string(' ', i * 2)).ToArray();

    private static string Quote(string value) => JsonSerializer.Serialize(value, WireJson.Options);

    private static bool NeedsJsonEscape(string value)
    {
        for (var i = 0; i < value.Length; i++)
        {
            var c = value[i];
            var safeAscii = c >= 0x20 && c <= 0x7E && c != '"' && c != '\\';
            var safeCjk = c >= 0x4E00 && c <= 0x9FA5;
            if (!safeAscii && !safeCjk) return true;
        }
        return false;
    }

    private static void AppendQuoted(StringBuilder text, string value)
    {
        if (!NeedsJsonEscape(value))
        {
            text.Append('"').Append(value).Append('"');
            return;
        }
        text.Append(Quote(value));
    }

    /// <summary>Marks one element that disappeared before its row could be read.</summary>
    public const string UnreadableElement = "[One child could not be read.]";

    /// <summary>Marks a child list whose remaining entries could not be enumerated.</summary>
    public const string IncompleteChildList = "[Child list incomplete.]";

    /// <summary>Returns the leading spaces for one tree level.</summary>
    public static string Indent(int level) =>
        (uint)level < (uint)IndentCache.Length ? IndentCache[level] : new(' ', level * 2);

    public static bool Retain(AccessibilityNode node) => node.ControlType is not ("Group" or "Other")
        || node.Name.Length != 0 || !string.IsNullOrEmpty(node.HelpText) || !string.IsNullOrEmpty(node.AutomationId)
        || node.HasValue || node.Patterns.Length != 0
        || node.Enabled == false || node.Focused == true || node.Selected.HasValue || node.Expanded.HasValue;

    public static string Format(AccessibilityNode node, string elementId, bool details)
    {
        var text = new StringBuilder(128).Append("- ");
        text.Append('[').Append(elementId).Append("] ");
        text.Append(node.ControlType);
        if (node.Enabled == false) text.Append(" disabled");
        if (node.Focused == true) text.Append(" focused");
        if (node.Selected is { } selected) text.Append(" selected=").Append(selected ? "true" : "false");
        if (node.Expanded is { } expanded) text.Append(" expanded=").Append(expanded ? "true" : "false");
        if (node.ValueWritable is { } writable) text.Append(" valueWritable=").Append(writable);
        if (node.SelectionWritable is { } selectionWritable) text.Append(" selectionWritable=").Append(selectionWritable ? "true" : "false");
        if (node.Name.Length != 0) { text.Append(' '); AppendQuoted(text, node.Name); }
        if (node.HasValue)
        {
            text.Append(" = ");
            if (node.Value is { } value) AppendQuoted(text, value);
            else text.Append("unavailable");
        }
        if (node.Placeholder is { } placeholder) { text.Append(" placeholder="); AppendQuoted(text, placeholder); }
        if (node.HelpText is { Length: > 0 } helpText) { text.Append(" helpText="); AppendQuoted(text, helpText); }
        if (node.AutomationId is { Length: > 0 } automationId) { text.Append(" automationId="); AppendQuoted(text, automationId); }
        if (node.HasSelection)
        {
            if (node.Selection is { } range && node.Value is { } value && range.Start >= 0 && range.Length >= 0
                && range.Start <= value.Length - range.Length)
                text.Append(" selection=[").Append(range.Start).Append(',').Append(range.Length).Append(']');
            else text.Append(" selection=unavailable");
            if (node.SelectedText is { Length: > 0 } selectedText) { text.Append(" selectedText="); AppendQuoted(text, selectedText); }
        }
        if (node.Patterns.Length != 0)
        {
            text.Append(" patterns=[");
            for (var i = 0; i < node.Patterns.Length; i++)
            {
                if (i > 0) text.Append(", ");
                AppendQuoted(text, node.Patterns[i]);
            }
            text.Append(']');
        }
        if (details && node.Bounds is { } bounds)
            text.Append(" bounds=[").Append(string.Join(",", new[] { bounds.X, bounds.Y, bounds.Width, bounds.Height }
                .Select(number => number.ToString("G", CultureInfo.InvariantCulture)))).Append(']');
        return text.ToString();
    }
}
