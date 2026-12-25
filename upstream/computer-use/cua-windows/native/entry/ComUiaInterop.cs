// Native COM UI Automation interop, vtable-exact interfaces, VARIANT decoding, and ownership tracking.
using System.Runtime.InteropServices;
using System.Security;
using System.Windows.Automation;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class UiaIds
{
    internal static readonly Guid ClsidCUIAutomation8 = new("e22ad333-b25f-460c-83d0-0581107395c9");
    internal static readonly Guid IidIUIAutomation = new("30cbe57d-d9d0-452a-ab13-7ac5ac4825ee");
    internal static readonly Guid IidIUIAutomation2 = new("34723aff-0c9d-49d0-9896-7ab52df8cd8a");

    // Core property IDs (16 total: RuntimeId + 15 Accessibility.Properties)
    internal const int RuntimeId = 30000;
    internal const int BoundingRectangle = 30001;
    internal const int ControlType = 30003;
    internal const int Name = 30005;
    internal const int HasKeyboardFocus = 30008;
    internal const int IsEnabled = 30010;
    internal const int AutomationId = 30011;
    internal const int HelpText = 30013;
    internal const int IsPassword = 30019;
    internal const int ValueValue = 30045;
    internal const int ValueIsReadOnly = 30046;
    internal const int RangeValueValue = 30047;
    internal const int RangeValueIsReadOnly = 30048;
    internal const int ExpandCollapseState = 30070;
    internal const int SelectionItemIsSelected = 30079;
    internal const int ToggleState = 30086;

    // Pattern-available property IDs (21 total matching PatternActions.Patterns)
    internal const int IsDockPatternAvailable = 30027;
    internal const int IsExpandCollapsePatternAvailable = 30028;
    internal const int IsGridItemPatternAvailable = 30029;
    internal const int IsGridPatternAvailable = 30030;
    internal const int IsInvokePatternAvailable = 30031;
    internal const int IsMultipleViewPatternAvailable = 30032;
    internal const int IsRangeValuePatternAvailable = 30033;
    internal const int IsScrollPatternAvailable = 30034;
    internal const int IsScrollItemPatternAvailable = 30035;
    internal const int IsSelectionItemPatternAvailable = 30036;
    internal const int IsSelectionPatternAvailable = 30037;
    internal const int IsTablePatternAvailable = 30038;
    internal const int IsTableItemPatternAvailable = 30039;
    internal const int IsTextPatternAvailable = 30040;
    internal const int IsTogglePatternAvailable = 30041;
    internal const int IsTransformPatternAvailable = 30042;
    internal const int IsValuePatternAvailable = 30043;
    internal const int IsWindowPatternAvailable = 30044;
    internal const int IsItemContainerPatternAvailable = 30108;
    internal const int IsVirtualizedItemPatternAvailable = 30109;
    internal const int IsSynchronizedInputPatternAvailable = 30110;

    // Pattern IDs (21 total matching PatternActions.Patterns)
    internal const int InvokePattern = 10000;
    internal const int SelectionPattern = 10001;
    internal const int ValuePattern = 10002;
    internal const int RangeValuePattern = 10003;
    internal const int ScrollPattern = 10004;
    internal const int ExpandCollapsePattern = 10005;
    internal const int GridPattern = 10006;
    internal const int GridItemPattern = 10007;
    internal const int MultipleViewPattern = 10008;
    internal const int WindowPattern = 10009;
    internal const int SelectionItemPattern = 10010;
    internal const int DockPattern = 10011;
    internal const int TablePattern = 10012;
    internal const int TableItemPattern = 10013;
    internal const int TextPattern = 10014;
    internal const int TogglePattern = 10015;
    internal const int TransformPattern = 10016;
    internal const int ScrollItemPattern = 10017;
    internal const int ItemContainerPattern = 10019;
    internal const int VirtualizedItemPattern = 10020;
    internal const int SynchronizedInputPattern = 10021;

    // ControlType IDs (25 matching Accessibility.ControlTypeName)
    internal const int ButtonControlType = 50000;
    internal const int CheckBoxControlType = 50002;
    internal const int ComboBoxControlType = 50003;
    internal const int EditControlType = 50004;
    internal const int HyperlinkControlType = 50005;
    internal const int ImageControlType = 50006;
    internal const int ListItemControlType = 50007;
    internal const int ListControlType = 50008;
    internal const int MenuControlType = 50009;
    internal const int MenuBarControlType = 50010;
    internal const int MenuItemControlType = 50011;
    internal const int RadioButtonControlType = 50013;
    internal const int ScrollBarControlType = 50014;
    internal const int SliderControlType = 50015;
    internal const int SpinnerControlType = 50016;
    internal const int TabControlType = 50018;
    internal const int TabItemControlType = 50019;
    internal const int TextControlType = 50020;
    internal const int TreeControlType = 50023;
    internal const int TreeItemControlType = 50024;
    internal const int GroupControlType = 50026;
    internal const int DataGridControlType = 50028;
    internal const int DocumentControlType = 50030;
    internal const int WindowControlType = 50032;
    internal const int TableControlType = 50036;

    // UIA TreeScope values
    internal const int TreeScopeElement = 0x1;
    internal const int TreeScopeChildren = 0x2;
    internal const int TreeScopeElementAndChildren = TreeScopeElement | TreeScopeChildren;
    internal const int TreeScopeSubtree = 0x7;

    // UIA AutomationElementMode values
    internal const int AutomationElementModeNone = 0;
    internal const int AutomationElementModeFull = 1;

    // HRESULTs
    internal const int UIA_E_ELEMENTNOTENABLED = unchecked((int)0x80040200);
    internal const int UIA_E_ELEMENTNOTAVAILABLE = unchecked((int)0x80040201);
    internal const int UIA_E_NOTSUPPORTED = unchecked((int)0x80040204);
    internal const int UIA_E_INVALIDOPERATION = unchecked((int)0x80131509);
    internal const int UIA_E_TIMEOUT = unchecked((int)0x80131505);
    internal const int E_NOINTERFACE = unchecked((int)0x80004002);
    internal const int E_ACCESSDENIED = unchecked((int)0x80070005);
    internal const int E_OUTOFMEMORY = unchecked((int)0x8007000E);
    internal const int E_INVALIDARG = unchecked((int)0x80070057);
    internal const int RPC_E_SERVERCALL_RETRYLATER = unchecked((int)0x8001010A);

    internal static readonly int[] AllReadProperties =
    [
        RuntimeId,
        ControlType, Name, HelpText, AutomationId,
        IsEnabled, HasKeyboardFocus, IsPassword, BoundingRectangle,
        ValueValue, ValueIsReadOnly,
        RangeValueValue, RangeValueIsReadOnly,
        SelectionItemIsSelected, ToggleState, ExpandCollapseState,
        IsInvokePatternAvailable, IsTogglePatternAvailable, IsSelectionItemPatternAvailable,
        IsExpandCollapsePatternAvailable, IsScrollItemPatternAvailable, IsValuePatternAvailable,
        IsRangeValuePatternAvailable, IsScrollPatternAvailable, IsTransformPatternAvailable,
        IsWindowPatternAvailable, IsDockPatternAvailable, IsMultipleViewPatternAvailable,
        IsVirtualizedItemPatternAvailable, IsSynchronizedInputPatternAvailable,
        IsSelectionPatternAvailable, IsGridPatternAvailable, IsGridItemPatternAvailable,
        IsTablePatternAvailable, IsTableItemPatternAvailable, IsTextPatternAvailable,
        IsItemContainerPatternAvailable,
    ];

    internal static string ControlTypeName(int? id) => id switch
    {
        EditControlType => "Edit",
        DocumentControlType => "Document",
        ButtonControlType => "Button",
        CheckBoxControlType => "CheckBox",
        RadioButtonControlType => "RadioButton",
        TextControlType => "Text",
        WindowControlType => "Window",
        MenuBarControlType => "MenuBar",
        MenuControlType => "Menu",
        MenuItemControlType => "MenuItem",
        ComboBoxControlType => "ComboBox",
        ListControlType => "List",
        ListItemControlType => "ListItem",
        TreeControlType => "Tree",
        TreeItemControlType => "TreeItem",
        TabControlType => "Tab",
        TabItemControlType => "TabItem",
        SliderControlType => "Slider",
        SpinnerControlType => "Spinner",
        ScrollBarControlType => "ScrollBar",
        ImageControlType => "Image",
        HyperlinkControlType => "Hyperlink",
        TableControlType => "Table",
        DataGridControlType => "DataGrid",
        GroupControlType => "Group",
        _ => "Other",
    };
}

internal static class UiaComErrors
{
    internal static Exception FromHResult(int hr) => hr switch
    {
        UiaIds.UIA_E_ELEMENTNOTAVAILABLE => new ElementNotAvailableException(),
        UiaIds.UIA_E_ELEMENTNOTENABLED => new ElementNotEnabledException(),
        UiaIds.E_INVALIDARG => new ArgumentException("Invalid UI Automation argument"),
        UiaIds.UIA_E_INVALIDOPERATION or UiaIds.UIA_E_NOTSUPPORTED =>
            new InvalidOperationException("UI Automation operation is not valid in the current state"),
        UiaIds.E_ACCESSDENIED => new UnauthorizedAccessException("Windows refused UI Automation access"),
        UiaIds.E_OUTOFMEMORY => new OutOfMemoryException("UI Automation ran out of memory"),
        UiaIds.UIA_E_TIMEOUT => new TimeoutException("UI Automation timed out"),
        UiaIds.RPC_E_SERVERCALL_RETRYLATER => new COMException("UI Automation provider busy", hr),
        _ => Marshal.GetExceptionForHR(hr) ?? new COMException("UI Automation COM error", hr),
    };

    internal static void ThrowIfFailed(int hr)
    {
        if (hr < 0) throw FromHResult(hr);
    }

    internal static T Call<T>(Func<T> call)
    {
        try { return call(); }
        catch (COMException error) when (ShouldTranslate(error.HResult))
        {
            throw FromHResult(error.HResult);
        }
    }

    internal static void Call(Action call)
    {
        try { call(); }
        catch (COMException error) when (ShouldTranslate(error.HResult))
        {
            throw FromHResult(error.HResult);
        }
    }

    private static bool ShouldTranslate(int hr) => hr is
        UiaIds.UIA_E_ELEMENTNOTAVAILABLE
        or UiaIds.UIA_E_ELEMENTNOTENABLED
        or UiaIds.UIA_E_INVALIDOPERATION
        or UiaIds.UIA_E_NOTSUPPORTED
        or UiaIds.E_ACCESSDENIED
        or UiaIds.E_INVALIDARG
        or UiaIds.UIA_E_TIMEOUT
        or UiaIds.E_OUTOFMEMORY;
}

[StructLayout(LayoutKind.Sequential)]
internal struct ComPoint
{
    public int X;
    public int Y;
}

// Win32 VARIANT layout: 24 bytes on 64-bit, 16 bytes on 32-bit.
// Decodes scalar/BSTR/SAFEARRAY values without creating managed RCWs for ReservedNotSupportedValue.
[StructLayout(LayoutKind.Sequential)]
internal struct ComVariant
{
    public ushort vt;
    public ushort wReserved1;
    public ushort wReserved2;
    public ushort wReserved3;
    public nint data1;
    public nint data2;

    internal const ushort VT_EMPTY = 0;
    internal const ushort VT_NULL = 1;
    internal const ushort VT_I4 = 3;
    internal const ushort VT_R8 = 5;
    internal const ushort VT_BSTR = 8;
    internal const ushort VT_BOOL = 11;
    internal const ushort VT_UNKNOWN = 13;
    internal const ushort VT_ARRAY = 0x2000;

    internal void Clear()
    {
        if (vt is VT_EMPTY or VT_NULL or VT_I4 or VT_R8 or VT_BOOL)
        {
            vt = VT_EMPTY;
            data1 = 0;
            data2 = 0;
            return;
        }
        if (vt == VT_UNKNOWN)
        {
            var unk = data1;
            vt = VT_EMPTY;
            data1 = 0;
            data2 = 0;
            if (unk != 0) ComRawUia.Release(unk);
            return;
        }
        if (vt == VT_BSTR)
        {
            var bstr = data1;
            vt = VT_EMPTY;
            data1 = 0;
            data2 = 0;
            if (bstr != 0) OleAut32.SysFreeString(bstr);
            return;
        }
        _ = OleAut32.VariantClear(ref this);
    }

    internal bool? TryGetBool()
    {
        if (vt != VT_BOOL) return null;
        unsafe
        {
            fixed (nint* ptr = &data1)
                return *(short*)ptr != 0;
        }
    }

    internal int? TryGetInt()
    {
        if (vt != VT_I4) return null;
        unsafe
        {
            fixed (nint* ptr = &data1)
                return *(int*)ptr;
        }
    }

    internal double? TryGetDouble()
    {
        if (vt != VT_R8) return null;
        unsafe
        {
            fixed (nint* ptr = &data1)
                return *(double*)ptr;
        }
    }

    internal string? TryGetString()
    {
        if (vt != VT_BSTR) return null;
        return data1 == 0 ? "" : Marshal.PtrToStringBSTR(data1);
    }

    internal int[]? TryGetIntArray()
    {
        if (vt != (VT_ARRAY | VT_I4) || data1 == 0) return null;
        return OleAut32.ReadIntSafeArray(data1);
    }

    internal (double X, double Y, double Width, double Height)? TryGetBounds()
    {
        if (vt != (VT_ARRAY | VT_R8) || data1 == 0) return null;
        return OleAut32.TryReadBoundsSafeArray(data1, out var bounds) ? bounds : null;
    }
}

[SuppressUnmanagedCodeSecurity]
internal static class OleAut32
{
    private const ushort FadfHaveVarType = 0x0080;

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeSafeArray1D
    {
        public ushort cDims;
        public ushort fFeatures;
        public uint cbElements;
        public uint cLocks;
        public nint pvData;
        public uint cElements;
        public int lLbound;
    }

    [DllImport("oleaut32.dll")]
    internal static extern int VariantClear(ref ComVariant pvarg);

    [DllImport("oleaut32.dll")]
    internal static extern void SysFreeString(nint bstr);

    [DllImport("oleaut32.dll")]
    internal static extern int SafeArrayDestroy(nint psa);

    [DllImport("oleaut32.dll")]
    private static extern uint SafeArrayGetDim(nint psa);

    [DllImport("oleaut32.dll")]
    private static extern int SafeArrayGetVartype(nint psa, out ushort vt);

    [DllImport("oleaut32.dll")]
    private static extern int SafeArrayGetLBound(nint psa, uint dim, out int lBound);

    [DllImport("oleaut32.dll")]
    private static extern int SafeArrayGetUBound(nint psa, uint dim, out int uBound);

    [DllImport("oleaut32.dll")]
    private static extern int SafeArrayAccessData(nint psa, out nint pvData);

    [DllImport("oleaut32.dll")]
    private static extern int SafeArrayUnaccessData(nint psa);

    [DllImport("ole32.dll")]
    internal static extern int CoCreateInstance(
        [In] ref Guid rclsid,
        nint pUnkOuter,
        uint dwClsContext,
        [In] ref Guid riid,
        [MarshalAs(UnmanagedType.IUnknown)] out object? ppv);

    internal static int[]? ReadAndDestroyIntSafeArray(nint psa)
    {
        if (psa == 0) return null;
        try { return ReadIntSafeArray(psa); }
        finally { _ = SafeArrayDestroy(psa); }
    }

    internal static int[]? ReadIntSafeArray(nint psa)
    {
        if (IntPtr.Size == 8 && psa != 0)
        {
            unsafe
            {
                var sa = *(NativeSafeArray1D*)psa;
                if ((sa.fFeatures & FadfHaveVarType) != 0)
                {
                    if (sa.cDims != 1 || sa.cbElements != 4 || ((uint*)psa)[-1] != ComVariant.VT_I4)
                        return null;
                    if (sa.cElements == 0) return [];
                    if (sa.cElements <= 64 && sa.pvData != 0)
                    {
                        var fastCount = (int)sa.cElements;
                        var result = new int[fastCount];
                        var p = (int*)sa.pvData;
                        for (var i = 0; i < fastCount; i++) result[i] = p[i];
                        return result;
                    }
                }
            }
        }
        if (SafeArrayGetDim(psa) != 1) return null;
        if (SafeArrayGetVartype(psa, out var vt) < 0 || vt != ComVariant.VT_I4) return null;
        if (SafeArrayGetLBound(psa, 1, out var lower) < 0 || SafeArrayGetUBound(psa, 1, out var upper) < 0)
            return null;
        if (upper < lower) return [];
        var length = (long)upper - lower + 1;
        if (length > int.MaxValue) return null;
        var count = (int)length;
        if (count == 0) return [];
        var hr = SafeArrayAccessData(psa, out var ptr);
        if (hr < 0) return null;
        try
        {
            var result = new int[count];
            Marshal.Copy(ptr, result, 0, count);
            return result;
        }
        finally { _ = SafeArrayUnaccessData(psa); }
    }

    internal static bool TryReadBoundsSafeArray(nint psa, out (double X, double Y, double Width, double Height) bounds)
    {
        bounds = default;
        if (psa == 0) return false;
        if (IntPtr.Size == 8)
        {
            unsafe
            {
                var sa = *(NativeSafeArray1D*)psa;
                if ((sa.fFeatures & FadfHaveVarType) != 0)
                {
                    if (sa.cDims != 1 || sa.cbElements != 8 || sa.cElements != 4 || sa.pvData == 0 || ((uint*)psa)[-1] != ComVariant.VT_R8)
                        return false;
                    var p = (double*)sa.pvData;
                    double x = p[0], y = p[1], width = p[2], height = p[3];
                    if (!double.IsFinite(x) || !double.IsFinite(y) || !double.IsFinite(width) || !double.IsFinite(height))
                        return false;
                    if (width < 0 || height < 0) return false;
                    bounds = (x, y, width, height);
                    return true;
                }
            }
        }
        if (SafeArrayGetDim(psa) != 1) return false;
        if (SafeArrayGetVartype(psa, out var vt) < 0 || vt != ComVariant.VT_R8) return false;
        if (SafeArrayGetLBound(psa, 1, out var lower) < 0 || SafeArrayGetUBound(psa, 1, out var upper) < 0)
            return false;
        if (upper < lower || (long)upper - lower + 1 != 4) return false;
        var hr = SafeArrayAccessData(psa, out var ptr);
        if (hr < 0 || ptr == 0) return false;
        try
        {
            double x, y, width, height;
            unsafe
            {
                var p = (double*)ptr;
                x = p[0];
                y = p[1];
                width = p[2];
                height = p[3];
            }
            if (!double.IsFinite(x) || !double.IsFinite(y) || !double.IsFinite(width) || !double.IsFinite(height))
                return false;
            if (width < 0 || height < 0) return false;
            bounds = (x, y, width, height);
            return true;
        }
        finally { _ = SafeArrayUnaccessData(psa); }
    }

    internal static double[]? ReadDoubleSafeArray(nint psa, int? expectedLength = null)
    {
        if (SafeArrayGetDim(psa) != 1) return null;
        if (SafeArrayGetVartype(psa, out var vt) < 0 || vt != ComVariant.VT_R8) return null;
        if (SafeArrayGetLBound(psa, 1, out var lower) < 0 || SafeArrayGetUBound(psa, 1, out var upper) < 0)
            return null;
        if (upper < lower) return expectedLength is null or 0 ? [] : null;
        var length = (long)upper - lower + 1;
        if (length > int.MaxValue) return null;
        var count = (int)length;
        if (expectedLength is { } expected && count != expected) return null;
        if (count == 0) return [];
        var hr = SafeArrayAccessData(psa, out var ptr);
        if (hr < 0) return null;
        try
        {
            var result = new double[count];
            Marshal.Copy(ptr, result, 0, count);
            return result;
        }
        finally { _ = SafeArrayUnaccessData(psa); }
    }
}

// --- Vtable-exact COM interface declarations matching Windows SDK UIAutomationClient.h ---

[ComImport, SuppressUnmanagedCodeSecurity, Guid("352ffba8-0973-437c-a61f-f64cafd81df9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationCondition
{
}

[ComImport, SuppressUnmanagedCodeSecurity, Guid("b32a92b5-bc25-4078-9c08-d7ee95c48e03"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationCacheRequest
{
    [PreserveSig] int AddProperty(int propertyId);
    [PreserveSig] int AddPattern(int patternId);
    [PreserveSig] int Clone(out IUIAutomationCacheRequest? clonedRequest);
    [PreserveSig] int get_TreeScope(out int scope);
    [PreserveSig] int put_TreeScope(int scope);
    [PreserveSig] int get_TreeFilter(out IUIAutomationCondition? filter);
    [PreserveSig] int put_TreeFilter(IUIAutomationCondition filter);
    [PreserveSig] int get_AutomationElementMode(out int mode);
    [PreserveSig] int put_AutomationElementMode(int mode);
}

[ComImport, SuppressUnmanagedCodeSecurity, Guid("14314595-b4bc-4055-95f2-58f2e42c9855"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationElementArray
{
    [PreserveSig] int get_Length(out int length);
    [PreserveSig] int GetElement(int index, out IUIAutomationElement? element);
}

[ComImport, SuppressUnmanagedCodeSecurity, Guid("d22108aa-8ac5-49a5-837b-37bbb3d7591e"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationElement
{
    void SetFocus(); // [0]
    [PreserveSig] int GetRuntimeId(out nint runtimeId); // [1]
    void FindFirst(int scope, IUIAutomationCondition condition, out IUIAutomationElement? found); // [2]
    void FindAll(int scope, IUIAutomationCondition condition, out IUIAutomationElementArray? found); // [3]
    void FindFirstBuildCache(int scope, IUIAutomationCondition condition, IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? found); // [4]
    void FindAllBuildCache(int scope, IUIAutomationCondition condition, IUIAutomationCacheRequest cacheRequest, out IUIAutomationElementArray? found); // [5]
    [PreserveSig] int BuildUpdatedCache(IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? updatedElement); // [6]
    [PreserveSig] int GetCurrentPropertyValue(int propertyId, out ComVariant retVal); // [7]
    [PreserveSig] int GetCurrentPropertyValueEx(int propertyId, int ignoreDefaultValue, out ComVariant retVal); // [8]
    [PreserveSig] int GetCachedPropertyValue(int propertyId, out ComVariant retVal); // [9]
    [PreserveSig] int GetCachedPropertyValueEx(int propertyId, int ignoreDefaultValue, out ComVariant retVal); // [10]
    [PreserveSig] int GetCurrentPatternAs(int patternId, [In] ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object? patternObject); // [11]
    [PreserveSig] int GetCachedPatternAs(int patternId, [In] ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object? patternObject); // [12]
    [PreserveSig] int GetCurrentPattern(int patternId, [MarshalAs(UnmanagedType.IUnknown)] out object? patternObject); // [13]
    [PreserveSig] int GetCachedPattern(int patternId, [MarshalAs(UnmanagedType.IUnknown)] out object? patternObject); // [14]
    [PreserveSig] int GetCachedParent(out IUIAutomationElement? parent); // [15]
    [PreserveSig] int GetCachedChildren(out IUIAutomationElementArray? children); // [16]
}

[ComImport, SuppressUnmanagedCodeSecurity, Guid("4042c624-389c-4afc-a630-9df854a541fc"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationTreeWalker
{
    void GetParentElement(IUIAutomationElement element, out IUIAutomationElement? parent); // [0]
    void GetFirstChildElement(IUIAutomationElement element, out IUIAutomationElement? first); // [1]
    void GetLastChildElement(IUIAutomationElement element, out IUIAutomationElement? last); // [2]
    void GetNextSiblingElement(IUIAutomationElement element, out IUIAutomationElement? next); // [3]
    void GetPreviousSiblingElement(IUIAutomationElement element, out IUIAutomationElement? previous); // [4]
    void NormalizeElement(IUIAutomationElement element, out IUIAutomationElement? normalized); // [5]
    void GetParentElementBuildCache(IUIAutomationElement element, IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? parent); // [6]
    [PreserveSig] int GetFirstChildElementBuildCache(IUIAutomationElement element, IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? first); // [7]
    void GetLastChildElementBuildCache(IUIAutomationElement element, IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? last); // [8]
    [PreserveSig] int GetNextSiblingElementBuildCache(IUIAutomationElement element, IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? next); // [9]
}

[ComImport, SuppressUnmanagedCodeSecurity, Guid("30cbe57d-d9d0-452a-ab13-7ac5ac4825ee"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomation
{
    void CompareElements(IUIAutomationElement el1, IUIAutomationElement el2, out int areSame); // [0]
    void CompareRuntimeIds(nint runtimeId1, nint runtimeId2, out int areSame); // [1]
    void GetRootElement(out IUIAutomationElement? root); // [2]
    [PreserveSig] int ElementFromHandle(nint hwnd, out IUIAutomationElement? element); // [3]
    void ElementFromPoint(ComPoint pt, out IUIAutomationElement? element); // [4]
    void GetFocusedElement(out IUIAutomationElement? element); // [5]
    void GetRootElementBuildCache(IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? root); // [6]
    [PreserveSig] int ElementFromHandleBuildCache(nint hwnd, IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? element); // [7]
    void ElementFromPointBuildCache(ComPoint pt, IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? element); // [8]
    void GetFocusedElementBuildCache(IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? element); // [9]
    void CreateTreeWalker(IUIAutomationCondition condition, out IUIAutomationTreeWalker? walker); // [10]
    [PreserveSig] int get_ControlViewWalker(out IUIAutomationTreeWalker? walker); // [11]
    void get_ContentViewWalker(out IUIAutomationTreeWalker? walker); // [12]
    void get_RawViewWalker(out IUIAutomationTreeWalker? walker); // [13]
    void get_RawViewCondition(out IUIAutomationCondition? condition); // [14]
    [PreserveSig] int get_ControlViewCondition(out IUIAutomationCondition? condition); // [15]
    void get_ContentViewCondition(out IUIAutomationCondition? condition); // [16]
    [PreserveSig] int CreateCacheRequest(out IUIAutomationCacheRequest? cacheRequest); // [17]
}

[ComImport, Guid("fb377fbe-8ea6-46d5-9c73-6499642d3059"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationInvokePattern
{
    void Invoke(); // [0]
}

[ComImport, Guid("94cf8058-9b8d-4ab9-8bfd-4cd0a33c8c70"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationTogglePattern
{
    void Toggle(); // [0]
    void get_CurrentToggleState(out int retVal); // [1]
    void get_CachedToggleState(out int retVal); // [2]
}

[ComImport, Guid("a8efa66a-0fda-421a-9194-38021f3578ea"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationSelectionItemPattern
{
    void Select(); // [0]
    void AddToSelection(); // [1]
    void RemoveFromSelection(); // [2]
}

[ComImport, Guid("619be086-1f4e-4ee4-bafa-210128738730"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationExpandCollapsePattern
{
    void Expand(); // [0]
    void Collapse(); // [1]
}

[ComImport, Guid("b488300f-d015-4f19-9c29-bb595e3645ef"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationScrollItemPattern
{
    void ScrollIntoView(); // [0]
}

[ComImport, Guid("a94cd8b1-0844-4cd6-9d2d-640537ab39e9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationValuePattern
{
    void SetValue([MarshalAs(UnmanagedType.BStr)] string val); // [0]
    void get_CurrentValue([MarshalAs(UnmanagedType.BStr)] out string? retVal); // [1]
    void get_CurrentIsReadOnly(out int retVal); // [2]
}

[ComImport, Guid("59213f4f-7346-49e5-b120-80555987a148"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationRangeValuePattern
{
    void SetValue(double val); // [0]
    void get_CurrentValue(out double retVal); // [1]
    void get_CurrentIsReadOnly(out int retVal); // [2]
    void get_CurrentMaximum(out double retVal); // [3]
    void get_CurrentMinimum(out double retVal); // [4]
}

[ComImport, Guid("88f4d42a-e881-459d-a77c-73bbbb7e02dc"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationScrollPattern
{
    void Scroll(int horizontalAmount, int verticalAmount); // [0]
    void SetScrollPercent(double horizontalPercent, double verticalPercent); // [1]
}

[ComImport, Guid("a9b55844-a55d-4ef0-926d-569c16ff89bb"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationTransformPattern
{
    void Move(double x, double y); // [0]
    void Resize(double width, double height); // [1]
    void Rotate(double degrees); // [2]
}

[ComImport, Guid("0faef453-9208-43ef-bbb2-3b485177864f"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationWindowPattern
{
    void Close(); // [0]
    void WaitForInputIdle(int milliseconds, out int success); // [1]
    void SetWindowVisualState(int state); // [2]
}

[ComImport, Guid("fde5ef97-1464-48f6-90bf-43d0948e86ec"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationDockPattern
{
    void SetDockPosition(int dockPos); // [0]
}

[ComImport, Guid("8d253c91-1dc5-4bb5-b18f-ade16fa495e8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationMultipleViewPattern
{
    void GetViewName(int view, [MarshalAs(UnmanagedType.BStr)] out string? name); // [0]
    void SetCurrentView(int view); // [1]
}

[ComImport, Guid("6ba3d7a6-04cf-4f11-8793-a8d1cde9969f"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationVirtualizedItemPattern
{
    void Realize(); // [0]
}

[ComImport, Guid("2233be0b-afb7-448b-9fda-3b378aa5eae1"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationSynchronizedInputPattern
{
    void StartListening(int inputType); // [0]
    void Cancel(); // [1]
}

[ComImport, Guid("32eba289-3583-42c9-9c59-3b6d9a1e9b6a"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationTextPattern
{
    void RangeFromPoint(ComPoint pt, out IUIAutomationTextRange? range); // [0]
    void RangeFromChild(IUIAutomationElement child, out IUIAutomationTextRange? range); // [1]
    void GetSelection(out IUIAutomationTextRangeArray? ranges); // [2]
    void GetVisibleRanges(out IUIAutomationTextRangeArray? ranges); // [3]
    void get_DocumentRange(out IUIAutomationTextRange? range); // [4]
    void get_SupportedTextSelection(out int supportedTextSelection); // [5]
}

[ComImport, Guid("a543cc6a-f4ae-494b-8239-c814481187a8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationTextRange
{
    void Clone(out IUIAutomationTextRange? clonedRange); // [0]
    void Compare(IUIAutomationTextRange range, out int areSame); // [1]
    void CompareEndpoints(int srcEndPoint, IUIAutomationTextRange range, int targetEndPoint, out int compValue); // [2]
    void ExpandToEnclosingUnit(int textUnit); // [3]
    void FindAttribute(int attr, ComVariant val, int backward, out IUIAutomationTextRange? found); // [4]
    void FindText([MarshalAs(UnmanagedType.BStr)] string text, int backward, int ignoreCase, out IUIAutomationTextRange? found); // [5]
    void GetAttributeValue(int attr, out ComVariant value); // [6]
    void GetBoundingRectangles(out nint boundingRects); // [7]
    void GetEnclosingElement(out IUIAutomationElement? enclosingElement); // [8]
    void GetText(int maxLength, [MarshalAs(UnmanagedType.BStr)] out string? text); // [9]
    void Move(int unit, int count, out int moved); // [10]
    void MoveEndpointByUnit(int endpoint, int unit, int count, out int moved); // [11]
    void MoveEndpointByRange(int srcEndPoint, IUIAutomationTextRange range, int targetEndPoint); // [12]
    void Select(); // [13]
    void AddToSelection(); // [14]
    void RemoveFromSelection(); // [15]
    void ScrollIntoView(int alignToTop); // [16]
    void GetChildren(out IUIAutomationElementArray? children); // [17]
}

[ComImport, Guid("ce4ae76a-e717-4c98-81ea-47371d028eb6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IUIAutomationTextRangeArray
{
    void get_Length(out int length); // [0]
    void GetElement(int index, out IUIAutomationTextRange? element); // [1]
}

// --- Ownership tracking and deterministic RCW release ---

internal readonly record struct ComOwnershipSnapshot(
    long LiveElements,
    long LiveTransient,
    long LiveSnapshots,
    long TotalElementsAcquired,
    long TotalElementsReleased,
    long TotalTransientAcquired,
    long TotalTransientReleased,
    long TotalSnapshotsCreated,
    long TotalSnapshotsReleased,
    long TotalAbortedSnapshotReleases,
    long ComReads,
    long LegacyReads,
    long ComFallbacks);

internal static class ComOwnershipTracker
{
    private static long liveElements;
    private static long liveTransient;
    private static long liveSnapshots;
    private static long totalElementsAcquired;
    private static long totalElementsReleased;
    private static long totalTransientAcquired;
    private static long totalTransientReleased;
    private static long totalSnapshotsCreated;
    private static long totalSnapshotsReleased;
    private static long totalAbortedSnapshotReleases;
    private static long comReads;
    private static long legacyReads;
    private static long comFallbacks;

    internal static void ElementAcquired()
    {
        Interlocked.Increment(ref totalElementsAcquired);
        Interlocked.Increment(ref liveElements);
    }

    internal static void ElementReleased()
    {
        Interlocked.Increment(ref totalElementsReleased);
        Interlocked.Decrement(ref liveElements);
    }

    internal static void TransientAcquired()
    {
        Interlocked.Increment(ref totalTransientAcquired);
        Interlocked.Increment(ref liveTransient);
    }

    internal static void TransientReleased()
    {
        Interlocked.Increment(ref totalTransientReleased);
        Interlocked.Decrement(ref liveTransient);
    }

    internal static void SnapshotCreated()
    {
        Interlocked.Increment(ref totalSnapshotsCreated);
        Interlocked.Increment(ref liveSnapshots);
    }

    internal static void SnapshotReleased(bool aborted)
    {
        Interlocked.Increment(ref totalSnapshotsReleased);
        if (aborted) Interlocked.Increment(ref totalAbortedSnapshotReleases);
        Interlocked.Decrement(ref liveSnapshots);
    }

    internal static void RecordComRead() => Interlocked.Increment(ref comReads);
    internal static void RecordLegacyRead() => Interlocked.Increment(ref legacyReads);
    internal static void RecordComFallback() => Interlocked.Increment(ref comFallbacks);

    internal static ComOwnershipSnapshot Snapshot() => new(
        Interlocked.Read(ref liveElements),
        Interlocked.Read(ref liveTransient),
        Interlocked.Read(ref liveSnapshots),
        Interlocked.Read(ref totalElementsAcquired),
        Interlocked.Read(ref totalElementsReleased),
        Interlocked.Read(ref totalTransientAcquired),
        Interlocked.Read(ref totalTransientReleased),
        Interlocked.Read(ref totalSnapshotsCreated),
        Interlocked.Read(ref totalSnapshotsReleased),
        Interlocked.Read(ref totalAbortedSnapshotReleases),
        Interlocked.Read(ref comReads),
        Interlocked.Read(ref legacyReads),
        Interlocked.Read(ref comFallbacks));

    internal static void ResetForTests()
    {
        Interlocked.Exchange(ref liveElements, 0);
        Interlocked.Exchange(ref liveTransient, 0);
        Interlocked.Exchange(ref liveSnapshots, 0);
        Interlocked.Exchange(ref totalElementsAcquired, 0);
        Interlocked.Exchange(ref totalElementsReleased, 0);
        Interlocked.Exchange(ref totalTransientAcquired, 0);
        Interlocked.Exchange(ref totalTransientReleased, 0);
        Interlocked.Exchange(ref totalSnapshotsCreated, 0);
        Interlocked.Exchange(ref totalSnapshotsReleased, 0);
        Interlocked.Exchange(ref totalAbortedSnapshotReleases, 0);
        Interlocked.Exchange(ref comReads, 0);
        Interlocked.Exchange(ref legacyReads, 0);
        Interlocked.Exchange(ref comFallbacks, 0);
    }
}

internal static class ComRelease
{
    // Never call Marshal.FinalReleaseComObject; release only the single reference we own.
    internal static void ReleaseOnce(object? comObject)
    {
        if (comObject is not null && Marshal.IsComObject(comObject))
            _ = Marshal.ReleaseComObject(comObject);
    }
}

internal static unsafe class ComRawUia
{
    internal static void Release(nint ptr)
    {
        if (ptr == 0) return;
        _ = ((delegate* unmanaged[Stdcall]<nint, uint>)(*(nint**)ptr)[2])(ptr);
    }

    // UIAutomationClient.h: IUIAutomation2 extends the 58-slot IUIAutomation vtable.
    // Never use those extra slots on the base pointer, even for CUIAutomation8.
    internal static ComPtrLease QueryAutomation2(nint automation)
    {
#if NETFRAMEWORK
        var iid = UiaIds.IidIUIAutomation2;
        int hr = Marshal.QueryInterface(automation, ref iid, out var ptr);
#else
        int hr = Marshal.QueryInterface(automation, in UiaIds.IidIUIAutomation2, out var ptr);
#endif
        if (hr != UiaIds.E_NOINTERFACE) UiaComErrors.ThrowIfFailed(hr);
        if (hr != 0 || ptr == IntPtr.Zero) throw FocusUnavailable();
        return new ComPtrLease(ptr);
    }

    private static NativeFailure FocusUnavailable() =>
        new("UNSUPPORTED", "Cannot verify that UI Automation client auto-focus is disabled");

    internal static bool ReadAutoSetFocus(nint automation2)
    {
        var get = (delegate* unmanaged[Stdcall]<nint, int*, int>)(*(nint**)automation2)[58];
        int value = -1; // Win32 BOOL, not VARIANT_BOOL. Reject a missing or unexpected result.
        int hr = get(automation2, &value);
        UiaComErrors.ThrowIfFailed(hr);
        if (hr != 0 || value is not (0 or 1)) throw FocusUnavailable();
        return value != 0;
    }

    internal static bool DisableAutoSetFocus(nint automation2)
    {
        bool before = ReadAutoSetFocus(automation2);
        var put = (delegate* unmanaged[Stdcall]<nint, int, int>)(*(nint**)automation2)[59];
        int hr = put(automation2, 0);
        UiaComErrors.ThrowIfFailed(hr);
        if (hr != 0 || ReadAutoSetFocus(automation2)) throw FocusUnavailable();
        return before;
    }

    // IUIAutomation (IUnknown slots 0..2, interface method [k] at slot 3 + k)
    internal static int ElementFromHandle(nint uiaPtr, nint hwnd, out nint elementPtr)
    {
        nint result = 0;
        var hr = ((delegate* unmanaged[Stdcall]<nint, nint, nint*, int>)(*(nint**)uiaPtr)[6])(uiaPtr, hwnd, &result);
        elementPtr = result;
        return hr;
    }

    internal static int ElementFromHandleBuildCache(nint uiaPtr, nint hwnd, nint cacheReqPtr, out nint elementPtr)
    {
        nint result = 0;
        var hr = ((delegate* unmanaged[Stdcall]<nint, nint, nint, nint*, int>)(*(nint**)uiaPtr)[10])(uiaPtr, hwnd, cacheReqPtr, &result);
        elementPtr = result;
        return hr;
    }

    // IUIAutomationTreeWalker
    internal static int GetFirstChildElementBuildCache(nint walkerPtr, nint elemPtr, nint cacheReqPtr, out nint firstPtr)
    {
        nint result = 0;
        var hr = ((delegate* unmanaged[Stdcall]<nint, nint, nint, nint*, int>)(*(nint**)walkerPtr)[10])(walkerPtr, elemPtr, cacheReqPtr, &result);
        firstPtr = result;
        return hr;
    }

    internal static int GetNextSiblingElementBuildCache(nint walkerPtr, nint elemPtr, nint cacheReqPtr, out nint nextPtr)
    {
        nint result = 0;
        var hr = ((delegate* unmanaged[Stdcall]<nint, nint, nint, nint*, int>)(*(nint**)walkerPtr)[12])(walkerPtr, elemPtr, cacheReqPtr, &result);
        nextPtr = result;
        return hr;
    }

    // IUIAutomationElement
    internal static int GetRuntimeId(nint elemPtr, out nint psa)
    {
        nint result = 0;
        var hr = ((delegate* unmanaged[Stdcall]<nint, nint*, int>)(*(nint**)elemPtr)[4])(elemPtr, &result);
        psa = result;
        return hr;
    }

    internal static int BuildUpdatedCache(nint elemPtr, nint cacheReqPtr, out nint updatedPtr)
    {
        nint result = 0;
        var hr = ((delegate* unmanaged[Stdcall]<nint, nint, nint*, int>)(*(nint**)elemPtr)[9])(elemPtr, cacheReqPtr, &result);
        updatedPtr = result;
        return hr;
    }

    internal static int GetCurrentPropertyValueEx(nint elemPtr, int propertyId, int ignoreDefault, out ComVariant retVal)
    {
        ComVariant value = default;
        var hr = ((delegate* unmanaged[Stdcall]<nint, int, int, ComVariant*, int>)(*(nint**)elemPtr)[11])(elemPtr, propertyId, ignoreDefault, &value);
        retVal = value;
        return hr;
    }

    internal static int GetCachedPropertyValueEx(nint elemPtr, int propertyId, int ignoreDefault, out ComVariant retVal)
    {
        ComVariant value = default;
        var hr = ((delegate* unmanaged[Stdcall]<nint, int, int, ComVariant*, int>)(*(nint**)elemPtr)[13])(elemPtr, propertyId, ignoreDefault, &value);
        retVal = value;
        return hr;
    }

    internal static int GetCurrentPatternAs(nint elemPtr, int patternId, ref Guid riid, out nint patternPtr)
    {
        nint result = 0;
        fixed (Guid* pRiid = &riid)
        {
            var hr = ((delegate* unmanaged[Stdcall]<nint, int, Guid*, nint*, int>)(*(nint**)elemPtr)[14])(elemPtr, patternId, pRiid, &result);
            patternPtr = result;
            return hr;
        }
    }

    internal static int GetCachedChildren(nint elemPtr, out nint arrayPtr)
    {
        nint result = 0;
        var hr = ((delegate* unmanaged[Stdcall]<nint, nint*, int>)(*(nint**)elemPtr)[19])(elemPtr, &result);
        arrayPtr = result;
        return hr;
    }

    // IUIAutomationElementArray
    internal static int ArrayGetLength(nint arrayPtr, out int length)
    {
        var result = 0;
        var hr = ((delegate* unmanaged[Stdcall]<nint, int*, int>)(*(nint**)arrayPtr)[3])(arrayPtr, &result);
        length = result;
        return hr;
    }

    internal static int ArrayGetElement(nint arrayPtr, int index, out nint elemPtr)
    {
        nint result = 0;
        var hr = ((delegate* unmanaged[Stdcall]<nint, int, nint*, int>)(*(nint**)arrayPtr)[4])(arrayPtr, index, &result);
        elemPtr = result;
        return hr;
    }

    internal static bool TryGetCachedChildrenRaw(nint elemPtr, out nint arrayPtr)
    {
        var hr = GetCachedChildren(elemPtr, out var rawArray);
        if (hr == UiaIds.E_INVALIDARG || hr == UiaIds.UIA_E_INVALIDOPERATION || hr == UiaIds.UIA_E_NOTSUPPORTED)
        {
            arrayPtr = 0;
            return false;
        }
        UiaComErrors.ThrowIfFailed(hr);
        arrayPtr = rawArray;
        return true;
    }

    internal static bool TryReadProperty(nint elemPtr, int propertyId, bool cached, out ComVariant value, bool ignoreDefaultValue = true)
    {
        var ignore = ignoreDefaultValue ? 1 : 0;
        var hr = cached
            ? GetCachedPropertyValueEx(elemPtr, propertyId, ignore, out value)
            : GetCurrentPropertyValueEx(elemPtr, propertyId, ignore, out value);
        if (hr == UiaIds.UIA_E_NOTSUPPORTED)
        {
            value = default;
            return false;
        }
        UiaComErrors.ThrowIfFailed(hr);
        return true;
    }
}

internal sealed class ComPtrLease : IDisposable
{
    private nint ptr;
    private readonly bool tracked;

    internal ComPtrLease(nint ptr)
    {
        this.ptr = ptr;
        if (ptr != 0)
        {
            tracked = true;
            ComOwnershipTracker.TransientAcquired();
        }
    }

    internal nint Value
    {
        get
        {
            var current = Volatile.Read(ref ptr);
            return current != IntPtr.Zero ? current : throw new ObjectDisposedException(nameof(ComPtrLease));
        }
    }

    internal bool HasValue => Volatile.Read(ref ptr) != IntPtr.Zero;

    public void Dispose()
    {
        var owned = Interlocked.Exchange(ref ptr, IntPtr.Zero);
        if (owned == IntPtr.Zero) return;
        try { ComRawUia.Release(owned); }
        finally
        {
            if (tracked) ComOwnershipTracker.TransientReleased();
        }
    }
}

internal sealed class ComLease<T> : IDisposable where T : class
{
    private T? value;
    private readonly bool tracked;

    internal ComLease(T? value)
    {
        this.value = value;
        if (value is not null)
        {
            tracked = true;
            ComOwnershipTracker.TransientAcquired();
        }
    }

    internal T Value => Volatile.Read(ref value) ?? throw new ObjectDisposedException(typeof(T).Name);
    internal bool HasValue => Volatile.Read(ref value) is not null;

    internal T Detach()
    {
        var owned = Interlocked.Exchange(ref value, null) ?? throw new ObjectDisposedException(typeof(T).Name);
        if (tracked) ComOwnershipTracker.TransientReleased();
        return owned;
    }

    public void Dispose()
    {
        var owned = Interlocked.Exchange(ref value, null);
        if (owned is null) return;
        try { ComRelease.ReleaseOnce(owned); }
        finally
        {
            if (tracked) ComOwnershipTracker.TransientReleased();
        }
    }
}

internal static class ComUiaCache
{
    internal static bool TryGetCachedChildrenRaw(IUIAutomationElement element, out IUIAutomationElementArray? array)
    {
        var hr = element.GetCachedChildren(out var rawArray);
        if (hr == UiaIds.E_INVALIDARG || hr == UiaIds.UIA_E_INVALIDOPERATION || hr == UiaIds.UIA_E_NOTSUPPORTED)
        {
            array = null;
            return false;
        }
        UiaComErrors.ThrowIfFailed(hr);
        // S_OK with a null array means the cached element is a leaf with zero children.
        array = rawArray;
        return true;
    }

    internal static bool TryReadProperty(IUIAutomationElement element, int propertyId, bool cached, out ComVariant value, bool ignoreDefaultValue = true)
    {
        var ignore = ignoreDefaultValue ? 1 : 0;
        var hr = cached
            ? element.GetCachedPropertyValueEx(propertyId, ignore, out value)
            : element.GetCurrentPropertyValueEx(propertyId, ignore, out value);
        if (hr == UiaIds.UIA_E_NOTSUPPORTED)
        {
            value = default;
            return false;
        }
        UiaComErrors.ThrowIfFailed(hr);
        return true;
    }
}

// MTA-owned singleton wrapping CUIAutomation, reusable cache requests, and ControlView walker.
internal sealed partial class ComUiaClient
{
    private const uint ClsCtxInProcServer = 1;
    private static ComUiaClient? instance;

    private readonly IUIAutomation automation;
    private readonly IUIAutomationCondition controlViewCondition;
    private readonly IUIAutomationTreeWalker controlViewWalker;
    private readonly IUIAutomationCacheRequest elementCache;
    private readonly IUIAutomationCacheRequest elementAndChildrenCache;
    private readonly IUIAutomationCacheRequest subtreeCache;
    private readonly IUIAutomationCacheRequest actionAvailabilityCache;
    private readonly nint automationPtr;
    private readonly nint controlViewWalkerPtr;
    private readonly nint elementCachePtr;
    private readonly nint elementAndChildrenCachePtr;
    private readonly nint subtreeCachePtr;
    private readonly nint actionAvailabilityCachePtr;

    internal static ComUiaClient Current => instance ??= Create();
    internal bool InitialAutoSetFocus { get; private init; }

    private ComUiaClient(
        IUIAutomation automation,
        IUIAutomationCondition controlViewCondition,
        IUIAutomationTreeWalker controlViewWalker,
        IUIAutomationCacheRequest elementCache,
        IUIAutomationCacheRequest elementAndChildrenCache,
        IUIAutomationCacheRequest subtreeCache,
        IUIAutomationCacheRequest actionAvailabilityCache,
        nint automationPtr,
        nint controlViewWalkerPtr,
        nint elementCachePtr,
        nint elementAndChildrenCachePtr,
        nint subtreeCachePtr,
        nint actionAvailabilityCachePtr)
    {
        this.automation = automation;
        this.controlViewCondition = controlViewCondition;
        this.controlViewWalker = controlViewWalker;
        this.elementCache = elementCache;
        this.elementAndChildrenCache = elementAndChildrenCache;
        this.subtreeCache = subtreeCache;
        this.actionAvailabilityCache = actionAvailabilityCache;
        this.automationPtr = automationPtr;
        this.controlViewWalkerPtr = controlViewWalkerPtr;
        this.elementCachePtr = elementCachePtr;
        this.elementAndChildrenCachePtr = elementAndChildrenCachePtr;
        this.subtreeCachePtr = subtreeCachePtr;
        this.actionAvailabilityCachePtr = actionAvailabilityCachePtr;
    }

    private static ComUiaClient Create()
    {
        // Trigger .NET UIAutomationClient's one-time registration of UIAutomationClientsideProviders
        // via UiaRegisterProviderCallback so native COM CUIAutomation inherits standard Win32/WinForms
        // client-side proxies (e.g. TextPattern on WindowsForms10.EDIT and full WinForms ComboBox trees).
        _ = AutomationElement.RootElement;
        var clsid = UiaIds.ClsidCUIAutomation8;
        var iid = UiaIds.IidIUIAutomation;
        var hr = OleAut32.CoCreateInstance(ref clsid, 0, ClsCtxInProcServer, ref iid, out var raw);
        UiaComErrors.ThrowIfFailed(hr);
        var uia = (IUIAutomation)(raw ?? throw new InvalidOperationException("CUIAutomation instance was null"));
        IUIAutomationCondition? condition = null;
        IUIAutomationTreeWalker? walker = null;
        IUIAutomationCacheRequest? elem = null;
        IUIAutomationCacheRequest? elemChildren = null;
        IUIAutomationCacheRequest? subtree = null;
        IUIAutomationCacheRequest? availability = null;
        nint uiaPtr = 0, walkerPtr = 0, elemPtr = 0, elemChildrenPtr = 0, subtreePtr = 0, availabilityPtr = 0;
        try
        {
            // Configure the single client before publishing any elements or patterns. This is
            // client-local, not a guarantee against providers that explicitly set focus themselves.
            uiaPtr = Marshal.GetComInterfaceForObject(uia, typeof(IUIAutomation));
            bool initialFocus;
            using (var v2 = ComRawUia.QueryAutomation2(uiaPtr))
                initialFocus = ComRawUia.DisableAutoSetFocus(v2.Value);

            UiaComErrors.ThrowIfFailed(uia.get_ControlViewCondition(out condition));
            if (condition is null) throw new InvalidOperationException("ControlViewCondition was null");
            UiaComErrors.ThrowIfFailed(uia.get_ControlViewWalker(out walker));
            if (walker is null) throw new InvalidOperationException("ControlViewWalker was null");
            elem = BuildCacheRequest(uia, condition, UiaIds.TreeScopeElement, UiaIds.AutomationElementModeFull, UiaIds.AllReadProperties);
            elemChildren = BuildCacheRequest(uia, condition, UiaIds.TreeScopeElementAndChildren, UiaIds.AutomationElementModeFull, UiaIds.AllReadProperties);
            subtree = BuildCacheRequest(uia, condition, UiaIds.TreeScopeSubtree, UiaIds.AutomationElementModeFull, UiaIds.AllReadProperties);
            availability = BuildCacheRequest(uia, condition, UiaIds.TreeScopeElement, UiaIds.AutomationElementModeNone,
                [
                    UiaIds.IsInvokePatternAvailable, UiaIds.IsTogglePatternAvailable, UiaIds.IsSelectionItemPatternAvailable,
                    UiaIds.IsExpandCollapsePatternAvailable, UiaIds.IsScrollItemPatternAvailable, UiaIds.IsValuePatternAvailable,
                    UiaIds.IsRangeValuePatternAvailable, UiaIds.IsScrollPatternAvailable, UiaIds.IsTransformPatternAvailable,
                    UiaIds.IsWindowPatternAvailable, UiaIds.IsDockPatternAvailable, UiaIds.IsMultipleViewPatternAvailable,
                    UiaIds.IsVirtualizedItemPatternAvailable, UiaIds.IsSynchronizedInputPatternAvailable,
                ]);
            walkerPtr = Marshal.GetComInterfaceForObject(walker, typeof(IUIAutomationTreeWalker));
            elemPtr = Marshal.GetComInterfaceForObject(elem, typeof(IUIAutomationCacheRequest));
            elemChildrenPtr = Marshal.GetComInterfaceForObject(elemChildren, typeof(IUIAutomationCacheRequest));
            subtreePtr = Marshal.GetComInterfaceForObject(subtree, typeof(IUIAutomationCacheRequest));
            availabilityPtr = Marshal.GetComInterfaceForObject(availability, typeof(IUIAutomationCacheRequest));
            return new ComUiaClient(uia, condition, walker, elem, elemChildren, subtree, availability,
                uiaPtr, walkerPtr, elemPtr, elemChildrenPtr, subtreePtr, availabilityPtr)
                { InitialAutoSetFocus = initialFocus };
        }
        catch
        {
            SafeReleasePtr(availabilityPtr);
            SafeReleasePtr(subtreePtr);
            SafeReleasePtr(elemChildrenPtr);
            SafeReleasePtr(elemPtr);
            SafeReleasePtr(walkerPtr);
            SafeReleasePtr(uiaPtr);
            SafeRelease(availability);
            SafeRelease(subtree);
            SafeRelease(elemChildren);
            SafeRelease(elem);
            SafeRelease(walker);
            SafeRelease(condition);
            SafeRelease(uia);
            throw;
        }
    }

    private static IUIAutomationCacheRequest BuildCacheRequest(
        IUIAutomation uia, IUIAutomationCondition condition, int scope, int mode, int[] propertyIds)
    {
        UiaComErrors.ThrowIfFailed(uia.CreateCacheRequest(out var request));
        if (request is null) throw new InvalidOperationException("CreateCacheRequest returned null");
        try
        {
            UiaComErrors.ThrowIfFailed(request.put_TreeFilter(condition));
            UiaComErrors.ThrowIfFailed(request.put_TreeScope(scope));
            UiaComErrors.ThrowIfFailed(request.put_AutomationElementMode(mode));
            foreach (var propertyId in propertyIds)
                UiaComErrors.ThrowIfFailed(request.AddProperty(propertyId));
            return request;
        }
        catch
        {
            SafeRelease(request);
            throw;
        }
    }

    private nint CachePtrFor(TreeReadStrategy strategy) => strategy switch
    {
        TreeReadStrategy.Subtree => subtreeCachePtr,
        TreeReadStrategy.ElementAndChildren => elementAndChildrenCachePtr,
        _ => elementCachePtr,
    };

    internal ComPtrLease ElementFromHandle(nint hwnd)
    {
        var hr = ComRawUia.ElementFromHandle(automationPtr, hwnd, out var elementPtr);
        UiaComErrors.ThrowIfFailed(hr);
        if (elementPtr == 0) throw new ElementNotAvailableException();
        return new ComPtrLease(elementPtr);
    }

    internal nint ElementFromHandleBuildCache(nint hwnd, TreeReadStrategy strategy)
    {
        var hr = ComRawUia.ElementFromHandleBuildCache(automationPtr, hwnd, CachePtrFor(strategy), out var elementPtr);
        UiaComErrors.ThrowIfFailed(hr);
        return elementPtr != 0 ? elementPtr : throw new ElementNotAvailableException();
    }

    internal nint BuildUpdatedCache(nint baseElementPtr, TreeReadStrategy strategy)
    {
        var hr = ComRawUia.BuildUpdatedCache(baseElementPtr, CachePtrFor(strategy), out var updatedPtr);
        UiaComErrors.ThrowIfFailed(hr);
        return updatedPtr != 0 ? updatedPtr : throw new ElementNotAvailableException();
    }

    internal nint FirstChildBuildCache(nint elementPtr)
    {
        var hr = ComRawUia.GetFirstChildElementBuildCache(controlViewWalkerPtr, elementPtr, elementCachePtr, out var childPtr);
        UiaComErrors.ThrowIfFailed(hr);
        return childPtr;
    }

    internal nint NextSiblingBuildCache(nint elementPtr)
    {
        var hr = ComRawUia.GetNextSiblingElementBuildCache(controlViewWalkerPtr, elementPtr, elementCachePtr, out var siblingPtr);
        UiaComErrors.ThrowIfFailed(hr);
        return siblingPtr;
    }

    internal ulong ReadPropertyBoolMask(nint elementPtr, int[] availablePropertyIds)
    {
        var hr = ComRawUia.BuildUpdatedCache(elementPtr, actionAvailabilityCachePtr, out var snapshotPtr);
        UiaComErrors.ThrowIfFailed(hr);
        using var lease = new ComPtrLease(snapshotPtr != 0 ? snapshotPtr : throw new ElementNotAvailableException());
        ulong mask = 0;
        for (var i = 0; i < availablePropertyIds.Length; i++)
        {
            var propId = availablePropertyIds[i];
            if (propId == 0) continue;
            ComVariant value = default;
            try
            {
                var propHr = ComRawUia.GetCachedPropertyValueEx(lease.Value, propId, ignoreDefault: 1, out value);
                if (propHr == UiaIds.UIA_E_NOTSUPPORTED) continue;
                if (propHr >= 0 && value.TryGetBool() == true)
                    mask |= 1UL << i;
                else if (propHr < 0)
                    UiaComErrors.ThrowIfFailed(propHr);
            }
            finally { value.Clear(); }
        }
        return mask;
    }

    internal static void DisposeSingleton()
    {
        var current = Interlocked.Exchange(ref instance, null);
        if (current is null) return;
        SafeReleasePtr(current.actionAvailabilityCachePtr);
        SafeReleasePtr(current.subtreeCachePtr);
        SafeReleasePtr(current.elementAndChildrenCachePtr);
        SafeReleasePtr(current.elementCachePtr);
        SafeReleasePtr(current.controlViewWalkerPtr);
        SafeReleasePtr(current.automationPtr);
        SafeRelease(current.actionAvailabilityCache);
        SafeRelease(current.subtreeCache);
        SafeRelease(current.elementAndChildrenCache);
        SafeRelease(current.elementCache);
        SafeRelease(current.controlViewWalker);
        SafeRelease(current.controlViewCondition);
        SafeRelease(current.automation);
    }

    private static void SafeReleasePtr(nint ptr)
    {
        if (ptr == 0) return;
        try { ComRawUia.Release(ptr); }
        catch { /* Shutdown release must continue releasing remaining singletons. */ }
    }

    private static void SafeRelease(object? comObject)
    {
        try { ComRelease.ReleaseOnce(comObject); }
        catch { /* Shutdown release must continue releasing remaining singletons. */ }
    }
}
