// Portable checks for COM UIA interop constants, error mapping, ownership tracking, pattern binding, and operation disposal.
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows.Automation;
using System.Windows.Automation.Text;
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;

internal static class ComUiaChecks
{
    [DllImport("oleaut32.dll")]
    private static extern nint SafeArrayCreateVector(ushort vt, int lLbound, uint cElements);

    [DllImport("oleaut32.dll")]
    private static extern int SafeArrayAccessData(nint psa, out nint pvData);

    [DllImport("oleaut32.dll")]
    private static extern int SafeArrayUnaccessData(nint psa);

    internal static void Run(Action<bool, string> check, Action<Action, string> refuses)
    {
        CheckVariantLayoutAndScalars(check);
        CheckControlTypesAndPatternMetadata(check);
        CheckErrorMappingAndFallbackBoundary(check);
        CheckComCacheHelpers(check);
        CheckComRawUiaVtableDispatch(check);
        CheckClientFocus(check);
        CheckComUiaElementReadNode(check);
        CheckSnapshotOwnershipAndPinning(check, refuses);
        CheckPatternComDispatch(check);
    }

    internal static async Task RunAsync(Action<bool, string> check)
    {
        await CheckOperationPrepareDisposal(check);
    }

    // Only the two SDK slots used after a successful IUIAutomation2 query. No desktop or UIA server.
    private unsafe struct FocusClient
    {
        public nint* Methods;
        public int Initial, PutHr, ReadHr, After, Gets, Puts, Written;
    }

    [UnmanagedCallersOnly(CallConvs = [typeof(System.Runtime.CompilerServices.CallConvStdcall)])]
    private static unsafe int GetFocus(nint self, int* value)
    {
        var client = (FocusClient*)self;
        bool initial = ++client->Gets == 1;
        *value = initial ? client->Initial : client->After;
        return initial ? 0 : client->ReadHr;
    }

    [UnmanagedCallersOnly(CallConvs = [typeof(System.Runtime.CompilerServices.CallConvStdcall)])]
    private static unsafe int PutFocus(nint self, int value)
    {
        var client = (FocusClient*)self;
        client->Puts++;
        client->Written = value;
        return client->PutHr;
    }

    private static unsafe void CheckClientFocus(Action<bool, string> check)
    {
        check(UiaIds.ClsidCUIAutomation8 == new Guid("e22ad333-b25f-460c-83d0-0581107395c9")
            && UiaIds.IidIUIAutomation2 == new Guid("34723aff-0c9d-49d0-9896-7ab52df8cd8a"), "SDK UIA8 class and v2 interface IDs");
        using var unrelated = new ComPtrLease(Marshal.GetComInterfaceForObject(new MockInvoke(), typeof(IUIAutomationInvokePattern)));
        bool rejected = false;
        try { using var unexpected = ComRawUia.QueryAutomation2(unrelated.Value); }
        catch (NativeFailure e) when (e.Code == "UNSUPPORTED") { rejected = true; }
        check(rejected, "Missing IUIAutomation2 never falls back to the default focusing client");

        nint* methods = stackalloc nint[60];
        methods[58] = (nint)(delegate* unmanaged[Stdcall]<nint, int*, int>)&GetFocus;
        methods[59] = (nint)(delegate* unmanaged[Stdcall]<nint, int, int>)&PutFocus;
        foreach (var (initial, putHr, readHr, after, expected) in new[]
        {
            (1, 0, 0, 0, "ok"), (0, 0, 0, 0, "ok"), (-1, 0, 0, 0, "unsupported"),
            (1, 1, 0, 0, "unsupported"), (1, UiaIds.E_ACCESSDENIED, 0, 0, "denied"),
            (1, 0, UiaIds.UIA_E_TIMEOUT, 0, "timeout"), (1, 0, 1, 0, "unsupported"),
            (1, 0, 0, 1, "unsupported"), (1, 0, 0, -1, "unsupported"),
        })
        {
            var client = new FocusClient { Methods = methods, Initial = initial, PutHr = putHr, ReadHr = readHr, After = after, Written = -1 };
            string result;
            try { result = ComRawUia.DisableAutoSetFocus((nint)(&client)) == (initial == 1) ? "ok" : "wrong-initial"; }
            catch (NativeFailure e) when (e.Code == "UNSUPPORTED") { result = "unsupported"; }
            catch (UnauthorizedAccessException) { result = "denied"; }
            catch (TimeoutException) { result = "timeout"; }
            check(result == expected && client.Puts == (initial == -1 ? 0 : 1) && (client.Puts == 0 || client.Written == 0)
                && client.Gets == (initial == -1 || putHr != 0 ? 1 : 2),
                $"AutoSetFocus: {initial}/{putHr}/{readHr}/{after} => {expected}, put(FALSE) once and verify");
        }
    }

    private static void CheckVariantLayoutAndScalars(Action<bool, string> check)
    {
        var expectedSize = IntPtr.Size == 8 ? 24 : 16;
        check(Marshal.SizeOf<ComVariant>() == expectedSize, $"ComVariant size matches Win32 VARIANT ({expectedSize})");

        var boolTrue = new ComVariant { vt = ComVariant.VT_BOOL, data1 = -1 };
        check(boolTrue.TryGetBool() == true, "VARIANT_TRUE (-1) decodes to true");
        var boolNonZero = new ComVariant { vt = ComVariant.VT_BOOL, data1 = 1 };
        check(boolNonZero.TryGetBool() == true, "Nonzero VT_BOOL decodes to true");
        var boolFalse = new ComVariant { vt = ComVariant.VT_BOOL, data1 = 0 };
        check(boolFalse.TryGetBool() == false, "VARIANT_FALSE (0) decodes to false");
        boolTrue.Clear();
        check(boolTrue.vt == ComVariant.VT_EMPTY && boolTrue.data1 == 0, "Scalar Clear resets VARIANT without P/Invoke");

        // Dirty upper 32 bits must not corrupt VT_I4 decoding on 64-bit.
        var intVar = new ComVariant { vt = ComVariant.VT_I4, data1 = unchecked((nint)0x0000_0001_FFFF_FFFD) };
        check(intVar.TryGetInt() == -3, "VT_I4 reads only the low 32-bit integer slot");

        var dbl = new ComVariant { vt = ComVariant.VT_R8 };
        unsafe
        {
            var value = 42.25;
            nint* ptr = &dbl.data1;
            *(double*)ptr = value;
        }
        check(dbl.TryGetDouble() == 42.25, "VT_R8 decodes IEEE double accurately");

        var unknown = new ComVariant { vt = ComVariant.VT_UNKNOWN, data1 = 0x1234 };
        check(unknown.TryGetBool() is null && unknown.TryGetInt() is null && unknown.TryGetDouble() is null
            && unknown.TryGetString() is null && unknown.TryGetIntArray() is null && unknown.TryGetBounds() is null,
            "VT_UNKNOWN (NotSupported) decodes to null for every typed accessor");

        var empty = new ComVariant { vt = ComVariant.VT_EMPTY };
        check(empty.TryGetBool() is null && empty.TryGetString() is null, "VT_EMPTY decodes to null");

        var nullBstr = new ComVariant { vt = ComVariant.VT_BSTR, data1 = 0 };
        check(nullBstr.TryGetString() == "", "Null VT_BSTR decodes to empty string rather than unavailable");
    }

    private static void CheckControlTypesAndPatternMetadata(Action<bool, string> check)
    {
        var expected = new (int Id, string Name)[]
        {
            (50000, "Button"), (50002, "CheckBox"), (50003, "ComboBox"), (50004, "Edit"),
            (50005, "Hyperlink"), (50006, "Image"), (50007, "ListItem"), (50008, "List"),
            (50009, "Menu"), (50010, "MenuBar"), (50011, "MenuItem"), (50013, "RadioButton"),
            (50014, "ScrollBar"), (50015, "Slider"), (50016, "Spinner"), (50018, "Tab"),
            (50019, "TabItem"), (50020, "Text"), (50023, "Tree"), (50024, "TreeItem"),
            (50026, "Group"), (50028, "DataGrid"), (50030, "Document"), (50032, "Window"),
            (50036, "Table"),
        };
        foreach (var (id, name) in expected)
            check(UiaIds.ControlTypeName(id) == name, $"ControlType {id} maps to {name}");
        check(UiaIds.ControlTypeName(null) == "Other", "Null ControlType maps to Other");
        check(UiaIds.ControlTypeName(50099) == "Other", "Unknown ControlType maps to Other");

        check(PatternActions.Patterns.Length == 21, "Pattern registry preserves all 21 patterns");
        check(UiaIds.AllReadProperties.Length == 37, "COM cache request contains RuntimeId + 15 properties + 21 pattern flags");
        foreach (var pattern in PatternActions.Patterns)
        {
            check(pattern.PatternId == pattern.Pattern.Id, $"PatternId matches UIA for {pattern.Name}");
            check(pattern.AvailablePropertyId == pattern.Available.Id, $"AvailablePropertyId matches UIA for {pattern.Name}");
            if (pattern.Actions.Length > 0 || pattern.PatternId == UiaIds.TextPattern)
                check(pattern.ComInterfaceId != Guid.Empty, $"COM interface GUID present for {pattern.Name}");
            else
                check(pattern.ComInterfaceId == Guid.Empty, $"Query-only pattern omits COM action interface: {pattern.Name}");
        }
    }

    private static void CheckErrorMappingAndFallbackBoundary(Action<bool, string> check)
    {
        check(UiaComErrors.FromHResult(UiaIds.UIA_E_ELEMENTNOTAVAILABLE) is ElementNotAvailableException, "ELEMENTNOTAVAILABLE maps to ElementNotAvailableException");
        check(UiaComErrors.FromHResult(UiaIds.UIA_E_ELEMENTNOTENABLED) is ElementNotEnabledException, "ELEMENTNOTENABLED maps to ElementNotEnabledException");
        check(UiaComErrors.FromHResult(UiaIds.E_INVALIDARG) is ArgumentException, "E_INVALIDARG maps to ArgumentException");
        check(UiaComErrors.FromHResult(UiaIds.UIA_E_INVALIDOPERATION) is InvalidOperationException, "INVALIDOPERATION maps to InvalidOperationException");
        check(UiaComErrors.FromHResult(UiaIds.UIA_E_NOTSUPPORTED) is InvalidOperationException, "NOTSUPPORTED maps to InvalidOperationException");
        check(UiaComErrors.FromHResult(UiaIds.E_ACCESSDENIED) is UnauthorizedAccessException, "E_ACCESSDENIED maps to UnauthorizedAccessException");
        check(UiaComErrors.FromHResult(UiaIds.E_OUTOFMEMORY) is OutOfMemoryException, "E_OUTOFMEMORY maps to OutOfMemoryException");
        check(UiaComErrors.FromHResult(UiaIds.UIA_E_TIMEOUT) is TimeoutException, "TIMEOUT maps to TimeoutException");
        var busy = UiaComErrors.FromHResult(UiaIds.RPC_E_SERVERCALL_RETRYLATER);
        check(busy is COMException com && com.HResult == UiaIds.RPC_E_SERVERCALL_RETRYLATER, "RETRYLATER preserves COMException HRESULT");

        // Fallback allowed strictly for ElementNotAvailableException and RPC_E_SERVERCALL_RETRYLATER.
        check(AccessibilityTreeRead.IsPrefetchFallbackException(UiaComErrors.FromHResult(UiaIds.UIA_E_ELEMENTNOTAVAILABLE)), "Fallback allows ELEMENTNOTAVAILABLE");
        check(AccessibilityTreeRead.IsPrefetchFallbackException(busy), "Fallback allows RPC_E_SERVERCALL_RETRYLATER");
        check(!AccessibilityTreeRead.IsPrefetchFallbackException(UiaComErrors.FromHResult(UiaIds.E_ACCESSDENIED)), "Fallback refuses E_ACCESSDENIED");
        check(!AccessibilityTreeRead.IsPrefetchFallbackException(UiaComErrors.FromHResult(UiaIds.E_OUTOFMEMORY)), "Fallback refuses E_OUTOFMEMORY");
        check(!AccessibilityTreeRead.IsPrefetchFallbackException(UiaComErrors.FromHResult(UiaIds.UIA_E_TIMEOUT)), "Fallback refuses TIMEOUT");
        check(!AccessibilityTreeRead.IsPrefetchFallbackException(UiaComErrors.FromHResult(UiaIds.UIA_E_ELEMENTNOTENABLED)), "Fallback refuses ELEMENTNOTENABLED");
        check(!AccessibilityTreeRead.IsPrefetchFallbackException(new OperationCanceledException()), "Fallback refuses cancellation");
    }

    private sealed class MockUiaElement(int childrenHr, IUIAutomationElementArray? children, int propHr, ComVariant propVal) : IUIAutomationElement
    {
        public void SetFocus() => throw new NotImplementedException();
        public int GetRuntimeId(out nint runtimeId) => throw new NotImplementedException();
        public void FindFirst(int scope, IUIAutomationCondition condition, out IUIAutomationElement? found) => throw new NotImplementedException();
        public void FindAll(int scope, IUIAutomationCondition condition, out IUIAutomationElementArray? found) => throw new NotImplementedException();
        public void FindFirstBuildCache(int scope, IUIAutomationCondition condition, IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? found) => throw new NotImplementedException();
        public void FindAllBuildCache(int scope, IUIAutomationCondition condition, IUIAutomationCacheRequest cacheRequest, out IUIAutomationElementArray? found) => throw new NotImplementedException();
        public int BuildUpdatedCache(IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? updatedElement) => throw new NotImplementedException();
        public int GetCurrentPropertyValue(int propertyId, out ComVariant retVal) => throw new NotImplementedException();
        public int GetCurrentPropertyValueEx(int propertyId, int ignoreDefaultValue, out ComVariant retVal) { retVal = propVal; return propHr; }
        public int GetCachedPropertyValue(int propertyId, out ComVariant retVal) => throw new NotImplementedException();
        public int GetCachedPropertyValueEx(int propertyId, int ignoreDefaultValue, out ComVariant retVal) { retVal = propVal; return propHr; }
        public int GetCurrentPatternAs(int patternId, ref Guid riid, out object? patternObject) => throw new NotImplementedException();
        public int GetCachedPatternAs(int patternId, ref Guid riid, out object? patternObject) => throw new NotImplementedException();
        public int GetCurrentPattern(int patternId, out object? patternObject) => throw new NotImplementedException();
        public int GetCachedPattern(int patternId, out object? patternObject) => throw new NotImplementedException();
        public int GetCachedParent(out IUIAutomationElement? parent) => throw new NotImplementedException();
        public int GetCachedChildren(out IUIAutomationElementArray? arr) { arr = children; return childrenHr; }
    }

    private static void CheckComCacheHelpers(Action<bool, string> check)
    {
        var leaf = new MockUiaElement(0, null, 0, default);
        check(ComUiaCache.TryGetCachedChildrenRaw(leaf, out var leafArr) && leafArr is null,
            "S_OK with null cached children represents an empty cached leaf");

        foreach (var missingHr in new[] { UiaIds.E_INVALIDARG, UiaIds.UIA_E_INVALIDOPERATION, UiaIds.UIA_E_NOTSUPPORTED })
        {
            var missing = new MockUiaElement(missingHr, null, 0, default);
            check(!ComUiaCache.TryGetCachedChildrenRaw(missing, out var missingArr) && missingArr is null,
                $"Missing-cache HRESULT 0x{missingHr:X8} falls back to live traversal");
        }

        var gone = new MockUiaElement(UiaIds.UIA_E_ELEMENTNOTAVAILABLE, null, 0, default);
        var threwGone = false;
        try { ComUiaCache.TryGetCachedChildrenRaw(gone, out _); }
        catch (ElementNotAvailableException) { threwGone = true; }
        check(threwGone, "ELEMENTNOTAVAILABLE from GetCachedChildren throws instead of masking as missing cache");

        var unsupported = new MockUiaElement(0, null, UiaIds.UIA_E_NOTSUPPORTED, new ComVariant { vt = ComVariant.VT_BOOL, data1 = -1 });
        check(!ComUiaCache.TryReadProperty(unsupported, UiaIds.IsEnabled, cached: true, out var uVal) && uVal.vt == ComVariant.VT_EMPTY,
            "UIA_E_NOTSUPPORTED on cached property returns false with empty variant");
        check(!ComUiaCache.TryReadProperty(unsupported, UiaIds.BoundingRectangle, cached: false, out _),
            "UIA_E_NOTSUPPORTED on current property returns false instead of throwing");

        var present = new MockUiaElement(0, null, 0, new ComVariant { vt = ComVariant.VT_BOOL, data1 = -1 });
        check(ComUiaCache.TryReadProperty(present, UiaIds.IsEnabled, cached: true, out var pVal) && pVal.TryGetBool() == true,
            "S_OK cached property returns true with decoded variant");

        var goneProp = new MockUiaElement(0, null, UiaIds.UIA_E_ELEMENTNOTAVAILABLE, default);
        var threwProp = false;
        try { ComUiaCache.TryReadProperty(goneProp, UiaIds.IsEnabled, cached: false, out _); }
        catch (ElementNotAvailableException) { threwProp = true; }
        check(threwProp, "ELEMENTNOTAVAILABLE on property throws ElementNotAvailableException");

        // ignoreDefaultValue forwarding and zero-allocation bounds reader boundary checks.
        var recording = new RecordingMockUiaElement();
        ComUiaCache.TryReadProperty(recording, UiaIds.IsPassword, cached: true, out _, ignoreDefaultValue: false);
        ComUiaCache.TryReadProperty(recording, UiaIds.IsEnabled, cached: true, out _, ignoreDefaultValue: true);
        check(recording.Calls.Count == 2 && recording.Calls[0] == (UiaIds.IsPassword, 0) && recording.Calls[1] == (UiaIds.IsEnabled, 1),
            "TryReadProperty forwards ignoreDefaultValue=false as 0 and true as 1");

        check(!OleAut32.TryReadBoundsSafeArray(0, out _), "TryReadBoundsSafeArray rejects null SAFEARRAY pointer");

        // Null VT_BSTR and VT_UNKNOWN fast-path Clear checks.
        var nullBstrClear = new ComVariant { vt = ComVariant.VT_BSTR, data1 = 0 };
        nullBstrClear.Clear();
        check(nullBstrClear.vt == ComVariant.VT_EMPTY && nullBstrClear.data1 == 0 && nullBstrClear.data2 == 0,
            "Null VT_BSTR Clear resets VARIANT to VT_EMPTY safely");
        var nullUnkClear = new ComVariant { vt = ComVariant.VT_UNKNOWN, data1 = 0 };
        nullUnkClear.Clear();
        check(nullUnkClear.vt == ComVariant.VT_EMPTY && nullUnkClear.data1 == 0 && nullUnkClear.data2 == 0,
            "Null VT_UNKNOWN Clear resets VARIANT to VT_EMPTY safely");

        // Real Win32 SafeArrayCreateVector tests for direct NativeSafeArray1D fast paths.
        static nint CreateDoubleVector(double[] values)
        {
            var psa = SafeArrayCreateVector(ComVariant.VT_R8, 0, (uint)values.Length);
            if (psa == 0) throw new OutOfMemoryException("SafeArrayCreateVector(VT_R8) failed");
            if (values.Length > 0 && SafeArrayAccessData(psa, out var ptr) >= 0)
            {
                try { Marshal.Copy(values, 0, ptr, values.Length); }
                finally { _ = SafeArrayUnaccessData(psa); }
            }
            return psa;
        }
        static nint CreateIntVector(int[] values)
        {
            var psa = SafeArrayCreateVector(ComVariant.VT_I4, 0, (uint)values.Length);
            if (psa == 0) throw new OutOfMemoryException("SafeArrayCreateVector(VT_I4) failed");
            if (values.Length > 0 && SafeArrayAccessData(psa, out var ptr) >= 0)
            {
                try { Marshal.Copy(values, 0, ptr, values.Length); }
                finally { _ = SafeArrayUnaccessData(psa); }
            }
            return psa;
        }

        var validBoundsSa = CreateDoubleVector([10.5, 20.25, 300.0, 40.0]);
        try
        {
            check(OleAut32.TryReadBoundsSafeArray(validBoundsSa, out var b)
                && b == (10.5, 20.25, 300.0, 40.0),
                "TryReadBoundsSafeArray reads valid 4-double SAFEARRAY via fast path");
        }
        finally { _ = OleAut32.SafeArrayDestroy(validBoundsSa); }

        var shortBoundsSa = CreateDoubleVector([1.0, 2.0, 3.0]);
        try { check(!OleAut32.TryReadBoundsSafeArray(shortBoundsSa, out _), "TryReadBoundsSafeArray rejects length-3 SAFEARRAY"); }
        finally { _ = OleAut32.SafeArrayDestroy(shortBoundsSa); }

        var wrongTypeBoundsSa = CreateIntVector([1, 2, 3, 4]);
        try { check(!OleAut32.TryReadBoundsSafeArray(wrongTypeBoundsSa, out _), "TryReadBoundsSafeArray rejects VT_I4 SAFEARRAY"); }
        finally { _ = OleAut32.SafeArrayDestroy(wrongTypeBoundsSa); }

        var negativeWidthSa = CreateDoubleVector([1.0, 2.0, -5.0, 10.0]);
        try { check(!OleAut32.TryReadBoundsSafeArray(negativeWidthSa, out _), "TryReadBoundsSafeArray rejects negative width"); }
        finally { _ = OleAut32.SafeArrayDestroy(negativeWidthSa); }

        var nanBoundsSa = CreateDoubleVector([1.0, double.NaN, 10.0, 10.0]);
        try { check(!OleAut32.TryReadBoundsSafeArray(nanBoundsSa, out _), "TryReadBoundsSafeArray rejects NaN coordinate"); }
        finally { _ = OleAut32.SafeArrayDestroy(nanBoundsSa); }

        var intsSa = CreateIntVector([42, 123456, 7, -1]);
        try
        {
            var decoded = OleAut32.ReadIntSafeArray(intsSa);
            check(decoded is not null && decoded.SequenceEqual([42, 123456, 7, -1]),
                "ReadIntSafeArray decodes 4-int SAFEARRAY via fast path");
        }
        finally { _ = OleAut32.SafeArrayDestroy(intsSa); }

        var emptyIntsSa = CreateIntVector([]);
        try
        {
            var decodedEmpty = OleAut32.ReadIntSafeArray(emptyIntsSa);
            check(decodedEmpty is not null && decodedEmpty.Length == 0,
                "ReadIntSafeArray decodes empty VT_I4 SAFEARRAY to []");
        }
        finally { _ = OleAut32.SafeArrayDestroy(emptyIntsSa); }

        var destroyIntsSa = CreateIntVector([42, 123456, 7, -1]);
        var destroyedDecoded = OleAut32.ReadAndDestroyIntSafeArray(destroyIntsSa);
        check(destroyedDecoded is not null && destroyedDecoded.SequenceEqual([42, 123456, 7, -1]),
            "ReadAndDestroyIntSafeArray decodes and destroys valid SAFEARRAY");

        ComOwnershipTracker.ResetForTests();
    }

    private sealed class RecordingMockUiaElement : IUIAutomationElement
    {
        public List<(int PropId, int IgnoreDefault)> Calls { get; } = [];
        public void SetFocus() => throw new NotImplementedException();
        public int GetRuntimeId(out nint runtimeId) => throw new NotImplementedException();
        public void FindFirst(int scope, IUIAutomationCondition condition, out IUIAutomationElement? found) => throw new NotImplementedException();
        public void FindAll(int scope, IUIAutomationCondition condition, out IUIAutomationElementArray? found) => throw new NotImplementedException();
        public void FindFirstBuildCache(int scope, IUIAutomationCondition condition, IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? found) => throw new NotImplementedException();
        public void FindAllBuildCache(int scope, IUIAutomationCondition condition, IUIAutomationCacheRequest cacheRequest, out IUIAutomationElementArray? found) => throw new NotImplementedException();
        public int BuildUpdatedCache(IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? updatedElement) => throw new NotImplementedException();
        public int GetCurrentPropertyValue(int propertyId, out ComVariant retVal) => throw new NotImplementedException();
        public int GetCurrentPropertyValueEx(int propertyId, int ignoreDefaultValue, out ComVariant retVal) => GetCachedPropertyValueEx(propertyId, ignoreDefaultValue, out retVal);
        public int GetCachedPropertyValue(int propertyId, out ComVariant retVal) => throw new NotImplementedException();
        public int GetCachedPropertyValueEx(int propertyId, int ignoreDefaultValue, out ComVariant retVal)
        {
            Calls.Add((propertyId, ignoreDefaultValue));
            retVal = ignoreDefaultValue == 0 ? new ComVariant { vt = ComVariant.VT_BOOL, data1 = 0 } : default;
            return ignoreDefaultValue == 0 ? 0 : UiaIds.UIA_E_NOTSUPPORTED;
        }
        public int GetCurrentPatternAs(int patternId, ref Guid riid, out object? patternObject) => throw new NotImplementedException();
        public int GetCachedPatternAs(int patternId, ref Guid riid, out object? patternObject) => throw new NotImplementedException();
        public int GetCurrentPattern(int patternId, out object? patternObject) => throw new NotImplementedException();
        public int GetCachedPattern(int patternId, out object? patternObject) => throw new NotImplementedException();
        public int GetCachedParent(out IUIAutomationElement? parent) => throw new NotImplementedException();
        public int GetCachedChildren(out IUIAutomationElementArray? arr) => throw new NotImplementedException();
    }

    private sealed class RawMockElementArray(IUIAutomationElement[] items) : IUIAutomationElementArray
    {
        public int get_Length(out int length) { length = items.Length; return 0; }
        public int GetElement(int index, out IUIAutomationElement? element)
        {
            if ((uint)index >= (uint)items.Length) { element = null; return UiaIds.E_INVALIDARG; }
            element = items[index];
            return 0;
        }
    }

    private sealed class RawMockElement : IUIAutomationElement
    {
        public int ChildrenHr { get; set; }
        public IUIAutomationElementArray? Children { get; set; }
        public int PropHr { get; set; }
        public ComVariant PropValue { get; set; }
        public int[]? RuntimeIdValues { get; set; }
        public object? PatternObject { get; set; }
        public int PatternHr { get; set; }
        public List<(bool Cached, int PropId, int IgnoreDefault)> PropCalls { get; } = [];
        public Guid LastPatternIid { get; private set; }

        public void SetFocus() => throw new NotImplementedException();
        public int GetRuntimeId(out nint runtimeId)
        {
            if (RuntimeIdValues is null) { runtimeId = 0; return UiaIds.UIA_E_NOTSUPPORTED; }
            var psa = SafeArrayCreateVector(ComVariant.VT_I4, 0, (uint)RuntimeIdValues.Length);
            if (psa == 0) { runtimeId = 0; return UiaIds.E_OUTOFMEMORY; }
            if (RuntimeIdValues.Length > 0 && SafeArrayAccessData(psa, out var ptr) >= 0)
            {
                try { Marshal.Copy(RuntimeIdValues, 0, ptr, RuntimeIdValues.Length); }
                finally { _ = SafeArrayUnaccessData(psa); }
            }
            runtimeId = psa;
            return 0;
        }
        public void FindFirst(int scope, IUIAutomationCondition condition, out IUIAutomationElement? found) => throw new NotImplementedException();
        public void FindAll(int scope, IUIAutomationCondition condition, out IUIAutomationElementArray? found) => throw new NotImplementedException();
        public void FindFirstBuildCache(int scope, IUIAutomationCondition condition, IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? found) => throw new NotImplementedException();
        public void FindAllBuildCache(int scope, IUIAutomationCondition condition, IUIAutomationCacheRequest cacheRequest, out IUIAutomationElementArray? found) => throw new NotImplementedException();
        public int BuildUpdatedCache(IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? updatedElement) => throw new NotImplementedException();
        public int GetCurrentPropertyValue(int propertyId, out ComVariant retVal) => throw new NotImplementedException();
        public int GetCurrentPropertyValueEx(int propertyId, int ignoreDefaultValue, out ComVariant retVal)
        {
            PropCalls.Add((false, propertyId, ignoreDefaultValue));
            retVal = PropHr == 0 ? PropValue : default;
            return PropHr;
        }
        public int GetCachedPropertyValue(int propertyId, out ComVariant retVal) => throw new NotImplementedException();
        public int GetCachedPropertyValueEx(int propertyId, int ignoreDefaultValue, out ComVariant retVal)
        {
            PropCalls.Add((true, propertyId, ignoreDefaultValue));
            retVal = PropHr == 0 ? PropValue : default;
            return PropHr;
        }
        public int GetCurrentPatternAs(int patternId, ref Guid riid, out object? patternObject)
        {
            LastPatternIid = riid;
            patternObject = PatternHr == 0 ? PatternObject : null;
            return PatternHr;
        }
        public int GetCachedPatternAs(int patternId, ref Guid riid, out object? patternObject) => throw new NotImplementedException();
        public int GetCurrentPattern(int patternId, out object? patternObject) => throw new NotImplementedException();
        public int GetCachedPattern(int patternId, out object? patternObject) => throw new NotImplementedException();
        public int GetCachedParent(out IUIAutomationElement? parent) => throw new NotImplementedException();
        public int GetCachedChildren(out IUIAutomationElementArray? arr)
        {
            arr = ChildrenHr == 0 ? Children : null;
            return ChildrenHr;
        }
    }

    private static void CheckComRawUiaVtableDispatch(Action<bool, string> check)
    {
        ComOwnershipTracker.ResetForTests();
        var child = new RawMockElement { PropValue = new ComVariant { vt = ComVariant.VT_I4, data1 = 50000 } };
        var invokeMock = new MockInvoke();
        var root = new RawMockElement
        {
            RuntimeIdValues = [7, 42, -1],
            PatternObject = invokeMock,
        };
        var elemPtr = Marshal.GetComInterfaceForObject(root, typeof(IUIAutomationElement));
        try
        {
            // TryReadProperty: cached & current, ignoreDefaultValue false/true.
            root.PropHr = 0;
            root.PropValue = new ComVariant { vt = ComVariant.VT_BOOL, data1 = -1 };
            check(ComRawUia.TryReadProperty(elemPtr, UiaIds.IsEnabled, cached: true, out var cVal, ignoreDefaultValue: false)
                && cVal.TryGetBool() == true, "ComRawUia cached TryReadProperty decodes VT_BOOL true");
            check(ComRawUia.TryReadProperty(elemPtr, UiaIds.IsPassword, cached: false, out var curVal, ignoreDefaultValue: true)
                && curVal.TryGetBool() == true, "ComRawUia current TryReadProperty decodes VT_BOOL true");
            check(root.PropCalls.Count == 2
                && root.PropCalls[0] == (true, UiaIds.IsEnabled, 0)
                && root.PropCalls[1] == (false, UiaIds.IsPassword, 1),
                "ComRawUia TryReadProperty forwards cached flag and ignoreDefaultValue over vtable");

            root.PropHr = UiaIds.UIA_E_NOTSUPPORTED;
            check(!ComRawUia.TryReadProperty(elemPtr, UiaIds.BoundingRectangle, cached: true, out var unsup)
                && unsup.vt == ComVariant.VT_EMPTY,
                "ComRawUia TryReadProperty returns false on UIA_E_NOTSUPPORTED");

            root.PropHr = UiaIds.UIA_E_ELEMENTNOTAVAILABLE;
            var threwPropGone = false;
            try { ComRawUia.TryReadProperty(elemPtr, UiaIds.IsEnabled, cached: true, out _); }
            catch (ElementNotAvailableException) { threwPropGone = true; }
            check(threwPropGone, "ComRawUia TryReadProperty throws ElementNotAvailableException");

            // TryGetCachedChildrenRaw: leaf, missing-cache HRESULTs, gone error, and real array traversal.
            root.ChildrenHr = 0;
            root.Children = null;
            check(ComRawUia.TryGetCachedChildrenRaw(elemPtr, out var leafArr) && leafArr == 0,
                "ComRawUia TryGetCachedChildrenRaw treats S_OK + null as empty leaf");

            foreach (var missingHr in new[] { UiaIds.E_INVALIDARG, UiaIds.UIA_E_INVALIDOPERATION, UiaIds.UIA_E_NOTSUPPORTED })
            {
                root.ChildrenHr = missingHr;
                check(!ComRawUia.TryGetCachedChildrenRaw(elemPtr, out var missArr) && missArr == 0,
                    $"ComRawUia TryGetCachedChildrenRaw returns false for 0x{missingHr:X8}");
            }

            root.ChildrenHr = UiaIds.UIA_E_ELEMENTNOTAVAILABLE;
            var threwChildGone = false;
            try { ComRawUia.TryGetCachedChildrenRaw(elemPtr, out _); }
            catch (ElementNotAvailableException) { threwChildGone = true; }
            check(threwChildGone, "ComRawUia TryGetCachedChildrenRaw throws ElementNotAvailableException");

            root.ChildrenHr = 0;
            root.Children = new RawMockElementArray([child]);
            check(ComRawUia.TryGetCachedChildrenRaw(elemPtr, out var arrPtr) && arrPtr != 0,
                "ComRawUia TryGetCachedChildrenRaw returns non-zero raw array pointer");
            try
            {
                check(ComRawUia.ArrayGetLength(arrPtr, out var len) == 0 && len == 1,
                    "ComRawUia ArrayGetLength returns exact count over vtable");
                check(ComRawUia.ArrayGetElement(arrPtr, 0, out var childPtr) == 0 && childPtr != 0,
                    "ComRawUia ArrayGetElement returns non-zero raw child pointer");
                try
                {
                    check(ComRawUia.TryReadProperty(childPtr, UiaIds.ControlType, cached: true, out var ctVal)
                        && ctVal.TryGetInt() == 50000,
                        "ComRawUia reads child ControlType directly via raw pointer");
                }
                finally { ComRawUia.Release(childPtr); }
            }
            finally { ComRawUia.Release(arrPtr); }

            // GetRuntimeId -> ReadAndDestroyIntSafeArray.
            check(ComRawUia.GetRuntimeId(elemPtr, out var psa) == 0 && psa != 0,
                "ComRawUia GetRuntimeId returns real SAFEARRAY pointer");
            var rid = OleAut32.ReadAndDestroyIntSafeArray(psa);
            check(rid is not null && rid.SequenceEqual([7, 42, -1]),
                "ComRawUia GetRuntimeId decodes and destroys SAFEARRAY accurately");

            // GetCurrentPatternAs: Invoke pattern via GetUniqueObjectForIUnknown + raw release, plus E_NOINTERFACE.
            var iid = typeof(IUIAutomationInvokePattern).GUID;
            root.PatternHr = 0;
            check(ComRawUia.GetCurrentPatternAs(elemPtr, UiaIds.InvokePattern, ref iid, out var patternPtr) == 0 && patternPtr != 0,
                "ComRawUia GetCurrentPatternAs returns raw pattern pointer");
            check(root.LastPatternIid == iid, "ComRawUia GetCurrentPatternAs forwards IID unchanged");
            object wrapped;
            try { wrapped = Marshal.GetUniqueObjectForIUnknown(patternPtr); }
            finally { ComRawUia.Release(patternPtr); }
            try
            {
                ((IUIAutomationInvokePattern)wrapped).Invoke();
                check(invokeMock.Last == "Invoke", "Unique RCW from ComRawUia.GetCurrentPatternAs invokes Invoke()");
            }
            finally { ComRelease.ReleaseOnce(wrapped); }

            root.PatternHr = UiaIds.E_NOINTERFACE;
            check(ComRawUia.GetCurrentPatternAs(elemPtr, UiaIds.InvokePattern, ref iid, out var missingPatPtr) == UiaIds.E_NOINTERFACE
                && missingPatPtr == 0,
                "ComRawUia GetCurrentPatternAs propagates E_NOINTERFACE with zero pointer");

            // ComPtrLease acquire/dispose/double-dispose/ObjectDisposedException + tracker balance.
            var leasePtr = Marshal.GetComInterfaceForObject(child, typeof(IUIAutomationElement));
            var lease = new ComPtrLease(leasePtr);
            check(lease.HasValue && lease.Value == leasePtr && ComOwnershipTracker.Snapshot().LiveTransient == 1,
                "ComPtrLease tracks acquired raw COM pointer");
            lease.Dispose();
            lease.Dispose();
            var threwDisposed = false;
            try { _ = lease.Value; } catch (ObjectDisposedException) { threwDisposed = true; }
            var snap = ComOwnershipTracker.Snapshot();
            check(!lease.HasValue && threwDisposed && snap.LiveTransient == 0
                && snap.TotalTransientAcquired == 1 && snap.TotalTransientReleased == 1,
                "ComPtrLease disposes idempotently, throws after dispose, and balances transient counters");

            // ComVariant.Clear on a real CCW VT_UNKNOWN pointer.
            var unkPtr = Marshal.GetComInterfaceForObject(invokeMock, typeof(IUIAutomationInvokePattern));
            var unkVar = new ComVariant { vt = ComVariant.VT_UNKNOWN, data1 = unkPtr };
            unkVar.Clear();
            check(unkVar.vt == ComVariant.VT_EMPTY && unkVar.data1 == 0 && unkVar.data2 == 0,
                "ComVariant.Clear releases real CCW VT_UNKNOWN via ComRawUia.Release");
        }
        finally { ComRawUia.Release(elemPtr); }
        ComOwnershipTracker.ResetForTests();
    }

    private sealed class MockTextRange(string documentText, int start, int end, MockTextPattern owner) : IUIAutomationTextRange
    {
        public string DocumentText { get; } = documentText;
        public int Start { get; private set; } = start;
        public int End { get; private set; } = end;

        public void Clone(out IUIAutomationTextRange? clonedRange) =>
            clonedRange = new MockTextRange(DocumentText, Start, End, owner);
        public void Compare(IUIAutomationTextRange range, out int areSame) => throw new NotImplementedException();
        public void CompareEndpoints(int srcEndPoint, IUIAutomationTextRange range, int targetEndPoint, out int compValue)
        {
            if (owner.CompareError is int hr) throw new COMException("Comparison failed", hr);
            var other = (MockTextRange)range;
            int here = srcEndPoint == (int)TextPatternRangeEndpoint.Start ? Start : End;
            int there = targetEndPoint == (int)TextPatternRangeEndpoint.Start ? other.Start : other.End;
            compValue = here.CompareTo(there); // Only ordering is portable, not the distance.
        }
        public void ExpandToEnclosingUnit(int textUnit) => throw new NotImplementedException();
        public void FindAttribute(int attr, ComVariant val, int backward, out IUIAutomationTextRange? found) => throw new NotImplementedException();
        public void FindText(string text, int backward, int ignoreCase, out IUIAutomationTextRange? found) => throw new NotImplementedException();
        public void GetAttributeValue(int attr, out ComVariant value) => throw new NotImplementedException();
        public void GetBoundingRectangles(out nint boundingRects) => throw new NotImplementedException();
        public void GetEnclosingElement(out IUIAutomationElement? enclosingElement) => throw new NotImplementedException();
        public void GetText(int maxLength, out string? text)
        {
            var slice = DocumentText.Substring(Start, Math.Max(0, End - Start));
            text = maxLength >= 0 && slice.Length > maxLength ? slice[..maxLength] : slice;
        }
        public void Move(int unit, int count, out int moved) => throw new NotImplementedException();
        public void MoveEndpointByUnit(int endpoint, int unit, int count, out int moved) => throw new NotImplementedException();
        public void MoveEndpointByRange(int srcEndPoint, IUIAutomationTextRange range, int targetEndPoint)
        {
            owner.EndpointMoves++;
            var other = (MockTextRange)range;
            var pos = targetEndPoint == (int)TextPatternRangeEndpoint.Start ? other.Start : other.End;
            if (srcEndPoint == (int)TextPatternRangeEndpoint.Start) Start = pos;
            else End = pos;
        }
        public void Select() => throw new NotImplementedException();
        public void AddToSelection() => throw new NotImplementedException();
        public void RemoveFromSelection() => throw new NotImplementedException();
        public void ScrollIntoView(int alignToTop) => throw new NotImplementedException();
        public void GetChildren(out IUIAutomationElementArray? children) => throw new NotImplementedException();
    }

    private sealed class MockTextRangeArray(IUIAutomationTextRange[] items) : IUIAutomationTextRangeArray
    {
        public void get_Length(out int length) => length = items.Length;
        public void GetElement(int index, out IUIAutomationTextRange? element) => element = items[index];
    }

    private sealed class MockTextPattern(string documentText, int selStart, int selEnd,
        SupportedTextSelection supported = SupportedTextSelection.Single) : IUIAutomationTextPattern
    {
        public int EndpointMoves { get; set; }
        public int? CompareError { get; set; }
        public void RangeFromPoint(ComPoint pt, out IUIAutomationTextRange? range) => throw new NotImplementedException();
        public void RangeFromChild(IUIAutomationElement child, out IUIAutomationTextRange? range) => throw new NotImplementedException();
        public void GetSelection(out IUIAutomationTextRangeArray? ranges) =>
            ranges = new MockTextRangeArray([new MockTextRange(documentText, selStart, selEnd, this)]);
        public void GetVisibleRanges(out IUIAutomationTextRangeArray? ranges) => throw new NotImplementedException();
        public void get_DocumentRange(out IUIAutomationTextRange? range) =>
            range = new MockTextRange(documentText, 0, documentText.Length, this);
        public void get_SupportedTextSelection(out int supportedTextSelection) =>
            supportedTextSelection = (int)supported;
    }

    private sealed class ReadNodeMockElement : IUIAutomationElement
    {
        private static readonly HashSet<int> PatternAvailabilityIds =
            PatternActions.Patterns.Select(p => p.AvailablePropertyId).ToHashSet();

        private readonly Dictionary<int, Func<ComVariant>> props = new();
        private readonly Dictionary<int, object> patterns = new();
        public ReadNodeMockElement? Current { get; set; }

        public List<(int PropId, int IgnoreDefault)> QueriedProps { get; } = [];
        public int PatternCalls { get; private set; }

        public ReadNodeMockElement SetInt(int propId, int value)
        {
            props[propId] = () => new ComVariant { vt = ComVariant.VT_I4, data1 = value };
            return this;
        }

        public ReadNodeMockElement SetBool(int propId, bool value)
        {
            props[propId] = () => new ComVariant { vt = ComVariant.VT_BOOL, data1 = value ? -1 : 0 };
            return this;
        }

        public ReadNodeMockElement SetDouble(int propId, double value)
        {
            props[propId] = () =>
            {
                var v = new ComVariant { vt = ComVariant.VT_R8 };
                unsafe
                {
                    nint* ptr = &v.data1;
                    *(double*)ptr = value;
                }
                return v;
            };
            return this;
        }

        public ReadNodeMockElement SetString(int propId, string value)
        {
            props[propId] = () => new ComVariant { vt = ComVariant.VT_BSTR, data1 = Marshal.StringToBSTR(value) };
            return this;
        }

        public ReadNodeMockElement SetBounds(double x, double y, double width, double height)
        {
            props[UiaIds.BoundingRectangle] = () =>
            {
                var psa = SafeArrayCreateVector(ComVariant.VT_R8, 0, 4);
                if (psa == 0) throw new OutOfMemoryException("SafeArrayCreateVector(VT_R8) failed");
                if (SafeArrayAccessData(psa, out var ptr) >= 0)
                {
                    try { Marshal.Copy([x, y, width, height], 0, ptr, 4); }
                    finally { _ = SafeArrayUnaccessData(psa); }
                }
                return new ComVariant { vt = ComVariant.VT_ARRAY | ComVariant.VT_R8, data1 = psa };
            };
            return this;
        }

        public ReadNodeMockElement SetPattern(int patternId, object patternObject)
        {
            patterns[patternId] = patternObject;
            return this;
        }

        public void SetFocus() => throw new NotImplementedException();
        public int GetRuntimeId(out nint runtimeId) => throw new NotImplementedException();
        public void FindFirst(int scope, IUIAutomationCondition condition, out IUIAutomationElement? found) => throw new NotImplementedException();
        public void FindAll(int scope, IUIAutomationCondition condition, out IUIAutomationElementArray? found) => throw new NotImplementedException();
        public void FindFirstBuildCache(int scope, IUIAutomationCondition condition, IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? found) => throw new NotImplementedException();
        public void FindAllBuildCache(int scope, IUIAutomationCondition condition, IUIAutomationCacheRequest cacheRequest, out IUIAutomationElementArray? found) => throw new NotImplementedException();
        public int BuildUpdatedCache(IUIAutomationCacheRequest cacheRequest, out IUIAutomationElement? updatedElement) => throw new NotImplementedException();
        public int GetCurrentPropertyValue(int propertyId, out ComVariant retVal) => throw new NotImplementedException();
        public int GetCurrentPropertyValueEx(int propertyId, int ignoreDefaultValue, out ComVariant retVal) =>
            (Current ?? throw new NotImplementedException()).GetCachedPropertyValueEx(propertyId, ignoreDefaultValue, out retVal);
        public int GetCachedPropertyValue(int propertyId, out ComVariant retVal) => throw new NotImplementedException();
        public int GetCachedPropertyValueEx(int propertyId, int ignoreDefaultValue, out ComVariant retVal)
        {
            QueriedProps.Add((propertyId, ignoreDefaultValue));
            if (props.TryGetValue(propertyId, out var factory))
            {
                retVal = factory();
                return 0;
            }
            if (ignoreDefaultValue == 0 && (propertyId == UiaIds.IsPassword || PatternAvailabilityIds.Contains(propertyId)))
            {
                retVal = new ComVariant { vt = ComVariant.VT_BOOL, data1 = 0 };
                return 0;
            }
            retVal = default;
            return UiaIds.UIA_E_NOTSUPPORTED;
        }
        public int GetCurrentPatternAs(int patternId, ref Guid riid, out object? patternObject)
        {
            PatternCalls++;
            if (patterns.TryGetValue(patternId, out var obj))
            {
                patternObject = obj;
                return 0;
            }
            patternObject = null;
            return UiaIds.E_NOINTERFACE;
        }
        public int GetCachedPatternAs(int patternId, ref Guid riid, out object? patternObject) => throw new NotImplementedException();
        public int GetCurrentPattern(int patternId, out object? patternObject) => throw new NotImplementedException();
        public int GetCachedPattern(int patternId, out object? patternObject) => throw new NotImplementedException();
        public int GetCachedParent(out IUIAutomationElement? parent) => throw new NotImplementedException();
        public int GetCachedChildren(out IUIAutomationElementArray? arr) => throw new NotImplementedException();
    }

    private static void CheckComUiaElementReadNode(Action<bool, string> check)
    {
        ComOwnershipTracker.ResetForTests();
        var ctx = new RequestContext();
        static ComUiaElement Wrap(ReadNodeMockElement mock) =>
            new(Marshal.GetComInterfaceForObject(mock, typeof(IUIAutomationElement)));

        // Change live UIA properties without changing the retained snapshot.
        foreach (var button in new[] { true, false })
        {
            var type = button ? UiaIds.ButtonControlType : UiaIds.EditControlType;
            var pattern = button ? UiaIds.IsInvokePatternAvailable : UiaIds.IsValuePatternAvailable;
            var snapshot = new ReadNodeMockElement().SetInt(UiaIds.ControlType, type).SetBool(pattern, true)
                .SetString(UiaIds.Name, "Save").SetString(UiaIds.AutomationId, "task");
            var live = snapshot.Current = new ReadNodeMockElement().SetInt(UiaIds.ControlType, type).SetBool(pattern, true)
                .SetString(UiaIds.Name, "Save").SetString(UiaIds.AutomationId, "task").SetInt(30020, 21)
                .SetBool(UiaIds.IsEnabled, true).SetBool(UiaIds.HasKeyboardFocus, false).SetBool(UiaIds.ValueIsReadOnly, false);
            using var elem = Wrap(snapshot);
            bool Same() => elem.MatchesBackgroundAction(21, button, ctx);
            if (button)
            {
                check(!Same(), "No BM_CLICK if InvokePattern disappeared despite the advertised flag");
                snapshot.SetPattern(UiaIds.InvokePattern, new MockInvoke());
            }
            check(elem.SupportsBackgroundAction(button) && !elem.SupportsBackgroundAction(!button) && Same(), "Match the original HWND, role and pattern");
            live.SetInt(30020, 22); check(!Same(), "Reject a new native handle");
            live.SetInt(30020, 21).SetString(UiaIds.AutomationId, "other"); check(!Same(), "Reject a replaced control");
            live.SetString(UiaIds.AutomationId, "task").SetString(UiaIds.Name, "Delete"); check(!Same(), "Reject a renamed action");
            live.SetString(UiaIds.Name, "Save").SetBool(UiaIds.IsEnabled, false); check(!Same(), "Reject a disabled control");
            live.SetBool(UiaIds.IsEnabled, true).SetBool(UiaIds.HasKeyboardFocus, true); check(!Same(), "Reject keyboard focus");
            live.SetBool(UiaIds.HasKeyboardFocus, false).SetBool(pattern, false); check(!Same(), "Reject a lost pattern");
            live.SetBool(pattern, true).SetBool(UiaIds.ValueIsReadOnly, true); check(Same() == button, "Never write a read-only Edit");
        }

#if CUA_FAST_FORM_GUARD
        // A veto after resolving the live provider must still prevent the actual COM call.
        {
            var provider = new MockValue();
            var mock = new ReadNodeMockElement().SetPattern(UiaIds.ValuePattern, provider);
            using var elem = Wrap(mock);
            var write = elem.ResolveSetValue(WireJson.Parse("\"NEVER-WRITE\""), ctx);
            ctx.FastFormWrite = () => throw new NativeFailure("BATCH_GUARD_STOPPED", "user-takeover");
            try { write(); throw new Exception("Missed takeover at live COM write"); }
            catch (NativeFailure error) when (error.Code == "BATCH_GUARD_STOPPED") { }
            finally { ctx.FastFormWrite = null; }
            check(provider.Last is null && mock.PatternCalls == 2, "Last-moment veto leaves live COM provider untouched");
        }
#endif

        // Exercise the public native action resolvers with in-memory COM providers, not just the action table.
        {
            var first = new MockValue(); var live = new MockValue();
            var mock = new ReadNodeMockElement().SetPattern(UiaIds.ValuePattern, first);
            using var elem = Wrap(mock);
            var write = elem.ResolveSetValue(WireJson.Parse("\"PAIR-OK\""), ctx);
            mock.SetPattern(UiaIds.ValuePattern, live);
            write();
            check(first.Last is null && live.Last == "PAIR-OK" && mock.PatternCalls == 2, "SetValue rechecks live provider before dispatch");
            check(elem.ResolveInvoke(ctx) is null, "No action on Edit does not trigger a click fallback");
            var button = new MockInvoke();
            mock.SetPattern(UiaIds.InvokePattern, button);
            var invoke = elem.ResolveInvoke(ctx);
            check(button.Last is null && invoke is not null, "Resolving Invoke does not press the button");
            invoke!();
            check(button.Last == "Invoke", "Default button dispatch reaches the COM provider");
        }

        // Case 1: Button + pattern-guarded skip + bounds cache reuse.
        {
            var mock = new ReadNodeMockElement()
                .SetInt(UiaIds.ControlType, UiaIds.ButtonControlType)
                .SetString(UiaIds.Name, "Save")
                .SetString(UiaIds.HelpText, "Save file")
                .SetString(UiaIds.AutomationId, "btnSave")
                .SetBool(UiaIds.IsEnabled, true)
                .SetBool(UiaIds.HasKeyboardFocus, false)
                .SetBounds(10, 20, 100, 30)
                .SetBool(UiaIds.IsInvokePatternAvailable, true);
            using var elem = Wrap(mock);
            var node = elem.ReadNode(ctx);
            check(node.ControlType == "Button" && node.Name == "Save" && node.HelpText == "Save file"
                && node.AutomationId == "btnSave" && node.Enabled == true && node.Focused == false
                && !node.HasValue && node.Value is null && node.ValueWritable is null
                && node.Selected is null && node.Expanded is null && !node.HasSelection
                && node.Patterns.SequenceEqual(["Invoke"])
                && node.Bounds == (10, 20, 100, 30),
                "ReadNode reads Button cached properties and bounds accurately");

            int[] skippedProps =
            [
                UiaIds.ValueValue, UiaIds.ValueIsReadOnly,
                UiaIds.RangeValueValue, UiaIds.RangeValueIsReadOnly,
                UiaIds.ToggleState, UiaIds.ExpandCollapseState, UiaIds.SelectionItemIsSelected,
            ];
            check(skippedProps.All(id => mock.QueriedProps.All(q => q.PropId != id)),
                "ReadNode skips pattern-guarded properties when patterns are absent");

            var requiredZeroDefault = PatternActions.Patterns.Select(p => p.AvailablePropertyId)
                .Concat([UiaIds.IsPassword, UiaIds.IsEnabled, UiaIds.HasKeyboardFocus]);
            check(requiredZeroDefault.All(id => mock.QueriedProps.Any(q => q.PropId == id && q.IgnoreDefault == 0)),
                "ReadNode queries IsPassword, IsEnabled, HasKeyboardFocus, and pattern flags with ignoreDefaultValue=0");

            var boundsQueriesBefore = mock.QueriedProps.Count(c => c.PropId == UiaIds.BoundingRectangle);
            var cached = elem.TryGetCachedBounds();
            var boundsQueriesAfter = mock.QueriedProps.Count(c => c.PropId == UiaIds.BoundingRectangle);
            check(boundsQueriesBefore == 1 && boundsQueriesAfter == 1 && cached == (10, 20, 100, 30),
                "TryGetCachedBounds reuses bounds cached by ReadNode without querying again");
        }

        // Case 2: ValuePattern writable / read-only / unknown.
        foreach (var (readOnly, expectedWritable) in new (bool?, string)[] { (false, "true"), (true, "false"), (null, "unknown") })
        {
            var mock = new ReadNodeMockElement()
                .SetBool(UiaIds.IsValuePatternAvailable, true)
                .SetString(UiaIds.ValueValue, "hello");
            if (readOnly is bool ro) mock.SetBool(UiaIds.ValueIsReadOnly, ro);
            using var elem = Wrap(mock);
            var node = elem.ReadNode(ctx);
            check(node.HasValue && node.Value == "hello" && node.ValueWritable == expectedWritable,
                $"ReadNode maps ValuePattern IsReadOnly={readOnly?.ToString() ?? "absent"} to ValueWritable={expectedWritable}");
        }

        // Case 3: IsPassword=true suppresses ValueValue & TextPattern.
        {
            var mock = new ReadNodeMockElement()
                .SetInt(UiaIds.ControlType, UiaIds.EditControlType)
                .SetBool(UiaIds.IsPassword, true)
                .SetBool(UiaIds.IsValuePatternAvailable, true)
                .SetBool(UiaIds.IsTextPatternAvailable, true)
                .SetString(UiaIds.ValueValue, "secret")
                .SetBool(UiaIds.ValueIsReadOnly, false)
                .SetPattern(UiaIds.TextPattern, new MockTextPattern("secret", 0, 6));
            using var elem = Wrap(mock);
            var node = elem.ReadNode(ctx);
            check(node.HasValue && node.Value is null && node.ValueWritable == "true"
                && !node.HasSelection && node.SelectedText is null && node.Selection is null && node.SelectionWritable is null
                && mock.QueriedProps.All(q => q.PropId != UiaIds.ValueValue)
                && mock.PatternCalls == 0,
                "ReadNode suppresses ValueValue and TextPattern access when IsPassword=true");
        }

        // Case 4: Non-password TextPattern + single selection + Document fallback.
        {
            var mock = new ReadNodeMockElement()
                .SetInt(UiaIds.ControlType, UiaIds.DocumentControlType)
                .SetBool(UiaIds.IsPassword, false)
                .SetBool(UiaIds.IsTextPatternAvailable, true)
                .SetPattern(UiaIds.TextPattern, new MockTextPattern("Hello world!", 6, 11));
            using var elem = Wrap(mock);
            var node = elem.ReadNode(ctx);
            check(node.HasValue && node.Value == "Hello world!" && node.ValueWritable == "unknown"
                && node.HasSelection && node.SelectionWritable == true
                && node.SelectedText == "world" && node.Selection == new TextMatch(6, 5)
                && mock.PatternCalls == 1 && ComOwnershipTracker.Snapshot().LiveTransient == 0,
                "ReadNode reads TextPattern document, selection, and Document fallback with zero transient leaks");
        }

        // WindowsEditBoxRange may focus its HWND even when moving a cloned endpoint to itself.
        // Count actual provider calls, not just explicit element.SetFocus or selection changes.
        var edits = new (string Text, int Start, int End, TextMatch? Expected)[]
        {
            ("", 0, 0, new(0, 0)),
            ("PAIR-OK", 0, 0, new(0, 0)),
            ("PAIR-OK", 7, 7, new(7, 0)),
            ("PAIR-OK", 3, 3, null),
            ("A💡编号Z", 3, 5, new(3, 2)),
            ("aaaa", 1, 3, null), // overlapping duplicate: never guess the first occurrence
        };
        foreach (var (text, start, end, expected) in edits)
        foreach (bool readOnly in new[] { false, true })
        {
            var pattern = new MockTextPattern(text, start, end);
            var mock = new ReadNodeMockElement()
                .SetInt(UiaIds.ControlType, UiaIds.EditControlType)
                .SetString(UiaIds.AutomationId, "localPairB")
                .SetBool(UiaIds.HasKeyboardFocus, false)
                .SetBool(UiaIds.IsValuePatternAvailable, true)
                .SetBool(UiaIds.ValueIsReadOnly, readOnly)
                .SetString(UiaIds.ValueValue, text)
                .SetBool(UiaIds.IsTextPatternAvailable, true)
                .SetPattern(UiaIds.TextPattern, pattern);
            using var elem = Wrap(mock);
            var node = elem.ReadNode(ctx);
            check(node.Value == text && node.ValueWritable == (readOnly ? "false" : "true")
                && node.HasSelection && node.SelectedText == text[start..end] && node.Focused == false
                && ComOwnershipTracker.Snapshot().LiveTransient == 0,
                "Observation must retain value, writability and selected text without leaking ranges");
            check(pattern.EndpointMoves == 0, $"Reading {start}:{end} in an Edit must not move even cloned endpoints");
            check(node.Selection == expected, $"Wrong selection at {start}:{end} for {text}");
            if (expected is null)
                check(AccessibilityText.Format(node, "42", true).Contains("selection=unavailable"),
                    "An ambiguous selection offset is unavailable, not zero");
        }

        // A unique occurrence in the returned prefix is not necessarily unique in the document.
        {
            var pattern = new MockTextPattern("ABC ABC", 4, 7);
            using var elem = Wrap(new ReadNodeMockElement().SetBool(UiaIds.IsTextPatternAvailable, true)
                .SetPattern(UiaIds.TextPattern, pattern));
            var capped = new RequestContext { Config = ctx.Config with { MaxResponseBytes = 4 } };
            var node = elem.ReadNode(capped);
            check(node.Value == "ABC " && node.SelectedText == "ABC" && node.Selection is null && pattern.EndpointMoves == 0,
                "A truncated read must not place the second selection at the first match");
        }
        {
            var pattern = new MockTextPattern("PAIR-OK", 0, 0) { CompareError = UiaIds.UIA_E_NOTSUPPORTED };
            using var elem = Wrap(new ReadNodeMockElement().SetBool(UiaIds.IsTextPatternAvailable, true)
                .SetPattern(UiaIds.TextPattern, pattern));
            var node = elem.ReadNode(ctx);
            check(node.Value == "PAIR-OK" && node.Selection is null && pattern.EndpointMoves == 0,
                "Unsupported comparisons must not cause a mutating fallback");
            pattern.CompareError = UiaIds.E_ACCESSDENIED;
            try { elem.ReadNode(ctx); check(false, "Access denied must not be masked as an unknown position"); }
            catch (UnauthorizedAccessException) { check(ComOwnershipTracker.Snapshot().LiveTransient == 0, "Release ranges on failure"); }
        }

        // Case 5: RangeValuePattern.
        foreach (var (readOnly, expectedWritable) in new[] { (false, "true"), (true, "false") })
        {
            var mock = new ReadNodeMockElement()
                .SetInt(UiaIds.ControlType, UiaIds.SliderControlType)
                .SetBool(UiaIds.IsRangeValuePatternAvailable, true)
                .SetDouble(UiaIds.RangeValueValue, 42.5)
                .SetBool(UiaIds.RangeValueIsReadOnly, readOnly);
            using var elem = Wrap(mock);
            var node = elem.ReadNode(ctx);
            check(node.HasValue && node.Value == "42.5" && node.ValueWritable == expectedWritable,
                $"ReadNode reads RangeValuePattern with IsReadOnly={readOnly}");
        }

        // Case 6: Toggle / ExpandCollapse / SelectionItem / Edit fallback.
        foreach (var (toggleState, expectedValue) in new[] { (0, "false"), (1, "true"), (2, "mixed") })
        {
            var mock = new ReadNodeMockElement()
                .SetBool(UiaIds.IsTogglePatternAvailable, true)
                .SetInt(UiaIds.ToggleState, toggleState);
            using var elem = Wrap(mock);
            var node = elem.ReadNode(ctx);
            check(node.HasValue && node.Value == expectedValue,
                $"ReadNode maps ToggleState={toggleState} to {expectedValue}");
        }
        foreach (var (ecState, expectedExpanded) in new (int, bool?)[] { (0, false), (1, true), (2, null) })
        {
            var mock = new ReadNodeMockElement()
                .SetBool(UiaIds.IsExpandCollapsePatternAvailable, true)
                .SetInt(UiaIds.ExpandCollapseState, ecState);
            using var elem = Wrap(mock);
            var node = elem.ReadNode(ctx);
            check(node.Expanded == expectedExpanded,
                $"ReadNode maps ExpandCollapseState={ecState} to {expectedExpanded?.ToString() ?? "null"}");
        }
        foreach (var selected in new[] { true, false })
        {
            var mock = new ReadNodeMockElement()
                .SetBool(UiaIds.IsSelectionItemPatternAvailable, true)
                .SetBool(UiaIds.SelectionItemIsSelected, selected);
            using var elem = Wrap(mock);
            var node = elem.ReadNode(ctx);
            check(node.Selected == selected,
                $"ReadNode maps SelectionItemIsSelected={selected}");
        }
        {
            var mock = new ReadNodeMockElement().SetInt(UiaIds.ControlType, UiaIds.EditControlType);
            using var elem = Wrap(mock);
            var node = elem.ReadNode(ctx);
            check(!node.HasValue && node.Value is null && node.ValueWritable == "unknown",
                "ReadNode sets ValueWritable=unknown for Edit without Value/RangeValue/Text patterns");
        }

        // Case 7: Ownership tracker balance.
        var snap = ComOwnershipTracker.Snapshot();
        check(snap.LiveElements == 0 && snap.LiveTransient == 0
            && snap.TotalElementsAcquired > 0 && snap.TotalElementsAcquired == snap.TotalElementsReleased,
            "ReadNode checks leave ComOwnershipTracker balanced with zero live elements or transients");
        ComOwnershipTracker.ResetForTests();
    }

    private sealed class TrackedDisposable(string name, List<string> log, bool throwOnDispose = false) : IDisposable
    {
        public int DisposeCount { get; private set; }
        public void Dispose()
        {
            DisposeCount++;
            log.Add(name);
            if (throwOnDispose) throw new InvalidOperationException("dispose failed: " + name);
        }
    }

    private static void CheckSnapshotOwnershipAndPinning(Action<bool, string> check, Action<Action, string> refuses)
    {
        _ = refuses;
        ComOwnershipTracker.ResetForTests();
        var log = new List<string>();
        var a = new TrackedDisposable("a", log);
        var b = new TrackedDisposable("b", log, throwOnDispose: true);
        var c = new TrackedDisposable("c", log);

        var scheduled = 0;
        var res = new SnapshotResources(action => { scheduled++; action(); }, trackCom: true);
        res.Track(a);
        res.Track(b);
        res.Track(c);
        check(ComOwnershipTracker.Snapshot().LiveSnapshots == 1, "SnapshotCreated increments LiveSnapshots");

        // Fast-path sharing keeps resources alive across replacement until the last user releases.
        check(res.TryAddRef() && res.RefCount == 2, "TryAddRef bumps shared snapshot count");
        res.Release();
        check(log.Count == 0 && res.RefCount == 1 && ComOwnershipTracker.Snapshot().LiveSnapshots == 1, "Old snapshot release keeps shared resources alive");

        // SnapshotPin also holds a reference across replacement.
        var pin = SnapshotPin.TryCreate(res);
        check(pin is not null && res.RefCount == 2, "SnapshotPin retains snapshot across replacement");
        res.Release();
        check(log.Count == 0 && res.RefCount == 1, "Replacing snapshot while pinned does not free resources");
        pin!.Dispose();
        pin.Dispose(); // idempotent
        check(log.SequenceEqual(["c", "b", "a"]), "Final pin release disposes all resources in reverse order even if one throws");
        check(scheduled == 1 && res.RefCount == 0, "Release schedules MTA cleanup exactly once");
        var snap = ComOwnershipTracker.Snapshot();
        check(snap.LiveSnapshots == 0 && snap.TotalSnapshotsCreated == 1 && snap.TotalSnapshotsReleased == 1 && snap.TotalAbortedSnapshotReleases == 0,
            "Ownership tracker balances normal snapshot lifecycle");

        // Double release and post-release AddRef / Track.
        res.Release(aborted: true);
        check(ComOwnershipTracker.Snapshot().TotalSnapshotsReleased == 1, "Double release is idempotent");
        check(!res.TryAddRef() && SnapshotPin.TryCreate(res) is null, "Released snapshot refuses new refs and pins");
        var lateLog = new List<string>();
        var late = new TrackedDisposable("late", lateLog);
        var threw = false;
        try { res.Track(late); } catch (ObjectDisposedException) { threw = true; }
        check(threw && late.DisposeCount == 1, "Tracking into disposed snapshot disposes item and throws");

        // TrimTo releases unretained elements synchronously while keeping retained ones until final Release.
        var trimLog = new List<string>();
        var keep = new TrackedDisposable("keep", trimLog);
        var drop1 = new TrackedDisposable("drop1", trimLog);
        var drop2 = new TrackedDisposable("drop2", trimLog);
        var trimmed = new SnapshotResources(trackCom: true);
        trimmed.Track(keep);
        trimmed.Track(drop1);
        trimmed.Track(drop2);
        trimmed.TrimTo([keep]);
        check(trimLog.SequenceEqual(["drop2", "drop1"]) && trimmed.TrackedCount == 1 && keep.DisposeCount == 0,
            "TrimTo disposes unretained elements immediately while preserving retained ones");
        trimmed.Release(aborted: true);
        check(trimLog.SequenceEqual(["drop2", "drop1", "keep"]), "Aborted release disposes remaining retained elements");
        check(ComOwnershipTracker.Snapshot().LiveSnapshots == 0 && ComOwnershipTracker.Snapshot().TotalAbortedSnapshotReleases == 1,
            "Aborted release updates tracker counters");
        ComOwnershipTracker.ResetForTests();
    }

    private sealed class MockInvoke : IUIAutomationInvokePattern
    {
        public string? Last;
        public void Invoke() => Last = "Invoke";
    }
    private sealed class MockToggle : IUIAutomationTogglePattern
    {
        public string? Last;
        public void Toggle() => Last = "Toggle";
        public void get_CurrentToggleState(out int retVal) => retVal = 0;
        public void get_CachedToggleState(out int retVal) => retVal = 0;
    }
    private sealed class MockSelectionItem : IUIAutomationSelectionItemPattern
    {
        public string? Last;
        public void Select() => Last = "Select";
        public void AddToSelection() => Last = "AddToSelection";
        public void RemoveFromSelection() => Last = "RemoveFromSelection";
    }
    private sealed class MockExpandCollapse : IUIAutomationExpandCollapsePattern
    {
        public string? Last;
        public void Expand() => Last = "Expand";
        public void Collapse() => Last = "Collapse";
    }
    private sealed class MockScrollItem : IUIAutomationScrollItemPattern
    {
        public string? Last;
        public void ScrollIntoView() => Last = "ScrollIntoView";
    }
    private sealed class MockValue : IUIAutomationValuePattern
    {
        public string? Last;
        public void SetValue(string val) => Last = val;
        public void get_CurrentValue(out string? retVal) => retVal = Last;
        public void get_CurrentIsReadOnly(out int retVal) => retVal = 0;
    }
    private sealed class MockRangeValue : IUIAutomationRangeValuePattern
    {
        public double? Last;
        public void SetValue(double val) => Last = val;
        public void get_CurrentValue(out double retVal) => retVal = Last ?? 0;
        public void get_CurrentIsReadOnly(out int retVal) => retVal = 0;
        public void get_CurrentMaximum(out double retVal) => retVal = 100;
        public void get_CurrentMinimum(out double retVal) => retVal = 0;
    }
    private sealed class MockScroll : IUIAutomationScrollPattern
    {
        public string? Last;
        public void Scroll(int horizontalAmount, int verticalAmount) => Last = $"Scroll({horizontalAmount},{verticalAmount})";
        public void SetScrollPercent(double horizontalPercent, double verticalPercent) => Last = $"Percent({horizontalPercent},{verticalPercent})";
    }
    private sealed class MockTransform : IUIAutomationTransformPattern
    {
        public string? Last;
        public void Move(double x, double y) => Last = $"Move({x},{y})";
        public void Resize(double width, double height) => Last = $"Resize({width},{height})";
        public void Rotate(double degrees) => Last = $"Rotate({degrees})";
    }
    private sealed class MockWindow : IUIAutomationWindowPattern
    {
        public string? Last;
        public void Close() => Last = "Close";
        public void WaitForInputIdle(int milliseconds, out int success) => success = 1;
        public void SetWindowVisualState(int state) => Last = $"State({state})";
    }
    private sealed class MockDock : IUIAutomationDockPattern
    {
        public int? Last;
        public void SetDockPosition(int dockPos) => Last = dockPos;
    }
    private sealed class MockMultipleView : IUIAutomationMultipleViewPattern
    {
        public int? Last;
        public void GetViewName(int view, out string? name) => name = null;
        public void SetCurrentView(int view) => Last = view;
    }
    private sealed class MockVirtualizedItem : IUIAutomationVirtualizedItemPattern
    {
        public string? Last;
        public void Realize() => Last = "Realize";
    }
    private sealed class MockSynchronizedInput : IUIAutomationSynchronizedInputPattern
    {
        public string? Last;
        public void StartListening(int inputType) => Last = $"Start({inputType})";
        public void Cancel() => Last = "Cancel";
    }

    private static void CheckPatternComDispatch(Action<bool, string> check)
    {
        void RunAction(string action, string? jsonArg, object mock)
        {
            var arg = jsonArg is null ? (JsonElement?)null : WireJson.Parse(jsonArg);
            var resolved = PatternActions.ResolveOperation(action, arg);
            resolved.Com(mock);
        }

        var invoke = new MockInvoke(); RunAction("Invoke.Invoke", null, invoke); check(invoke.Last == "Invoke", "COM Invoke.Invoke");
        var toggle = new MockToggle(); RunAction("Toggle.Toggle", null, toggle); check(toggle.Last == "Toggle", "COM Toggle.Toggle");
        var sel = new MockSelectionItem();
        RunAction("SelectionItem.Select", null, sel); check(sel.Last == "Select", "COM SelectionItem.Select");
        RunAction("SelectionItem.AddToSelection", null, sel); check(sel.Last == "AddToSelection", "COM SelectionItem.AddToSelection");
        RunAction("SelectionItem.RemoveFromSelection", null, sel); check(sel.Last == "RemoveFromSelection", "COM SelectionItem.RemoveFromSelection");
        var ec = new MockExpandCollapse();
        RunAction("ExpandCollapse.Expand", null, ec); check(ec.Last == "Expand", "COM ExpandCollapse.Expand");
        RunAction("ExpandCollapse.Collapse", null, ec); check(ec.Last == "Collapse", "COM ExpandCollapse.Collapse");
        var si = new MockScrollItem(); RunAction("ScrollItem.ScrollIntoView", null, si); check(si.Last == "ScrollIntoView", "COM ScrollItem.ScrollIntoView");
        var val = new MockValue(); RunAction("Value.SetValue", "\"hello\"", val); check(val.Last == "hello", "COM Value.SetValue");
        var range = new MockRangeValue(); RunAction("RangeValue.SetValue", "42.5", range); check(range.Last == 42.5, "COM RangeValue.SetValue");

        var scroll = new MockScroll();
        RunAction("Scroll.Scroll", """{"horizontalAmount":"SmallDecrement","verticalAmount":"LargeIncrement"}""", scroll);
        check(scroll.Last == $"Scroll({(int)ScrollAmount.SmallDecrement},{(int)ScrollAmount.LargeIncrement})", "COM Scroll.Scroll");
        RunAction("Scroll.ScrollHorizontal", "\"SmallIncrement\"", scroll);
        check(scroll.Last == $"Scroll({(int)ScrollAmount.SmallIncrement},{(int)ScrollAmount.NoAmount})", "COM Scroll.ScrollHorizontal routes to Scroll(amount, NoAmount)");
        RunAction("Scroll.ScrollVertical", "\"LargeDecrement\"", scroll);
        check(scroll.Last == $"Scroll({(int)ScrollAmount.NoAmount},{(int)ScrollAmount.LargeDecrement})", "COM Scroll.ScrollVertical routes to Scroll(NoAmount, amount)");
        RunAction("Scroll.SetScrollPercent", """{"horizontalPercent":25,"verticalPercent":-1}""", scroll);
        check(scroll.Last == "Percent(25,-1)", "COM Scroll.SetScrollPercent");

        var transform = new MockTransform();
        RunAction("Transform.Move", """{"x":10,"y":20.5}""", transform); check(transform.Last == "Move(10,20.5)", "COM Transform.Move");
        RunAction("Transform.Resize", """{"width":800,"height":600}""", transform); check(transform.Last == "Resize(800,600)", "COM Transform.Resize");
        RunAction("Transform.Rotate", "15", transform); check(transform.Last == "Rotate(15)", "COM Transform.Rotate");

        var win = new MockWindow();
        RunAction("Window.Close", null, win); check(win.Last == "Close", "COM Window.Close");
        RunAction("Window.SetWindowVisualState", "\"Maximized\"", win); check(win.Last == $"State({(int)WindowVisualState.Maximized})", "COM Window.SetWindowVisualState");

        var dock = new MockDock(); RunAction("Dock.SetDockPosition", "\"Right\"", dock); check(dock.Last == (int)DockPosition.Right, "COM Dock.SetDockPosition");
        var mv = new MockMultipleView(); RunAction("MultipleView.SetCurrentView", "3", mv); check(mv.Last == 3, "COM MultipleView.SetCurrentView");
        var vi = new MockVirtualizedItem(); RunAction("VirtualizedItem.Realize", null, vi); check(vi.Last == "Realize", "COM VirtualizedItem.Realize");
        var sync = new MockSynchronizedInput();
        RunAction("SynchronizedInput.StartListening", "\"KeyDown\"", sync); check(sync.Last == $"Start({(int)SynchronizedInputType.KeyDown})", "COM SynchronizedInput.StartListening");
        RunAction("SynchronizedInput.Cancel", null, sync); check(sync.Last == "Cancel", "COM SynchronizedInput.Cancel");
    }

    private sealed class DisposableOp(string id, List<string> events) : IDisposable
    {
        public string Id { get; } = id;
        public int DisposeCount { get; private set; }
        public void Dispose()
        {
            DisposeCount++;
            events.Add("dispose:" + Id);
        }
    }

    private static async Task CheckOperationPrepareDisposal(Action<bool, string> check)
    {
        var pointer = new PointerTarget(1, 10, 10, new PointerGesture.Move());
        OperationPrepare Answering()
        {
            OperationPrepare? op = null;
            op = new(_ => { op!.Dispatch(); return Task.CompletedTask; });
            return op;
        }

        // Normal completion disposes operation once.
        {
            var events = new List<string>();
            var created = new List<DisposableOp>();
            await OperationPrepare.Execute(null, "1", 5000, () => TimeSpan.Zero, CancellationToken.None,
                wait => wait(),
                () => { var op = new DisposableOp($"op{created.Count}", events); created.Add(op); return Task.FromResult(op); },
                _ => null, _ => { }, op => { events.Add("perform:" + op.Id); return Task.FromResult("ok"); });
            check(created.Count == 1 && created[0].DisposeCount == 1 && events.SequenceEqual(["perform:op0", "dispose:op0"]),
                "OperationPrepare disposes operation after normal completion");
        }

        // Wait + re-resolve disposes first operation before creating second, then disposes second.
        {
            var events = new List<string>();
            var created = new List<DisposableOp>();
            await OperationPrepare.Execute(Answering(), "2", 5000, () => TimeSpan.Zero, CancellationToken.None,
                wait => wait(),
                () => { var op = new DisposableOp($"op{created.Count}", events); created.Add(op); events.Add("resolve:" + op.Id); return Task.FromResult(op); },
                _ => pointer, _ => events.Add("verify"), op => { events.Add("perform:" + op.Id); return Task.FromResult("ok"); });
            check(created.Count == 2 && created.All(o => o.DisposeCount == 1)
                && events.SequenceEqual(["resolve:op0", "verify", "dispose:op0", "resolve:op1", "perform:op1", "dispose:op1"]),
                "OperationPrepare disposes first operation before re-resolving and disposes second after perform");
        }

        // Failure in verify disposes first operation.
        {
            var events = new List<string>();
            var created = new List<DisposableOp>();
            try
            {
                await OperationPrepare.Execute(Answering(), "3", 5000, () => TimeSpan.Zero, CancellationToken.None,
                    wait => wait(),
                    () => { var op = new DisposableOp($"op{created.Count}", events); created.Add(op); return Task.FromResult(op); },
                    _ => pointer, _ => throw new NativeFailure("WINDOW_CHANGED", "moved"), op => Task.FromResult("bad"));
            }
            catch (NativeFailure) { }
            check(created.Count == 1 && created[0].DisposeCount == 1, "OperationPrepare disposes operation when verify fails");
        }

        // Failure in second resolve does not double-dispose first operation.
        {
            var events = new List<string>();
            var created = new List<DisposableOp>();
            try
            {
                await OperationPrepare.Execute(Answering(), "4", 5000, () => TimeSpan.Zero, CancellationToken.None,
                    wait => wait(),
                    () =>
                    {
                        if (created.Count == 1) throw new NativeFailure("STALE_SNAPSHOT", "gone");
                        var op = new DisposableOp($"op{created.Count}", events); created.Add(op); return Task.FromResult(op);
                    },
                    _ => pointer, _ => { }, op => Task.FromResult("bad"));
            }
            catch (NativeFailure) { }
            check(created.Count == 1 && created[0].DisposeCount == 1, "OperationPrepare disposes first operation once when second resolve throws");
        }

        // Cancellation during wait and exception in perform both dispose created operations.
        {
            var events = new List<string>();
            var created = new List<DisposableOp>();
            try
            {
                await OperationPrepare.Execute(Answering(), "5", 5000, () => TimeSpan.Zero, CancellationToken.None,
                    _ => throw new OperationCanceledException(),
                    () => { var op = new DisposableOp($"op{created.Count}", events); created.Add(op); return Task.FromResult(op); },
                    _ => pointer, _ => { }, op => Task.FromResult("bad"));
            }
            catch (OperationCanceledException) { }
            check(created.Count == 1 && created[0].DisposeCount == 1, "OperationPrepare disposes operation when wait is cancelled");

            events.Clear(); created.Clear();
            try
            {
                await OperationPrepare.Execute<DisposableOp, string>(null, "6", 5000, () => TimeSpan.Zero, CancellationToken.None,
                    wait => wait(),
                    () => { var op = new DisposableOp($"op{created.Count}", events); created.Add(op); return Task.FromResult(op); },
                    _ => null, _ => { }, _ => throw new InvalidOperationException("boom"));
            }
            catch (InvalidOperationException) { }
            check(created.Count == 1 && created[0].DisposeCount == 1, "OperationPrepare disposes operation when perform throws");
        }
    }
}
