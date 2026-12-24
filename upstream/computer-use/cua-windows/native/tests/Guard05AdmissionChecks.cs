using System.Text.Json;
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;

internal static class Guard05AdmissionChecks
{
    public static void Run(Action<bool, string> check, Action<Action, string> refuses, bool candidate)
    {
        const string id = "00000000-0000-4000-b000-000000000001";
        var arm = new { appHandle = "app", windowId = "202", snapshotId = "snap", durationMs = 25000 };
        static NativeRequest Parse(string method, object parameters) => NativeRequest.Parse(WireJson.Parse(
            JsonSerializer.Serialize(new { id = "one", method, @params = parameters })));

        check(Parse("getCapabilities", new { }).Method == "getCapabilities", "Existing requests remain valid");
        var controls = new (string Method, object Params)[]
        {
            ("armBatchGuard", arm),
            ("getBatchGuardStatus", new { guardId = id }),
            ("cancelBatchGuard", new { guardId = id, reason = "task-cleanup", category = "cancelled" }),
            ("disarmBatchGuard", new { guardId = id }),
        };
        foreach (var (method, parameters) in controls)
        {
            if (candidate)
            {
                var parsed = Parse(method, parameters);
                check(parsed.Method == method && parsed.Id == "one" && !parsed.Prepare, method + " binding");
                if (method == "armBatchGuard")
                    check(BatchGuard.ParseArmParams(parsed.Params).Window == 202, "Arm reaches the exact target");
                else check(parsed.Params.GetProperty("guardId").GetString() == id, "Guard ID remains bound");
            }
            else refuses(() => Parse(method, parameters), "INVALID_ARGUMENT");
            refuses(() => Parse(method, new { }), "INVALID_ARGUMENT");
            refuses(() => NativeRequest.Parse(WireJson.Parse(JsonSerializer.Serialize(
                new { id = "one", method, @params = parameters, prepare = true }))), "INVALID_ARGUMENT");
        }
        void Deny(string method, object p) => refuses(() => Parse(method, p), "INVALID_ARGUMENT");
        Deny("armBatchGuard", arm with { windowId = "0" });
        Deny("armBatchGuard", arm with { durationMs = 999 });
        Deny("armBatchGuard", arm with { durationMs = 120001 });
        Deny("armBatchGuard", arm with { snapshotId = "" });
        Deny("armBatchGuard", arm with { appHandle = " " });
        Deny("armBatchGuard", new { arm.appHandle, arm.windowId, arm.snapshotId, arm.durationMs, value = "unbound" });
        Deny("getBatchGuardStatus", new { guardId = id, windowId = "202" });
        Deny("cancelBatchGuard", new { guardId = id });
        Deny("cancelBatchGuard", new { guardId = id, reason = "bad reason", category = "cancelled" });
        Deny("disarmBatchGuard", new { guardId = "wrong" });
        Deny("arbitraryBatch", new { guardId = id });
        Deny("setValue", new { });
    }
}
