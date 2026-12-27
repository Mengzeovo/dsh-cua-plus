#if CUA_BATCH_GUARD_HARNESS || CUA_FAST_FORM_GUARD
using System.Text.Json;
using System.Text.Json.Nodes;

namespace DeepSeek.Cua.Protocol;

// Private, build-time-only extension of the embedded request schema. All requests still pass through
// WireJson and the same NativeRequest.Parse validator. The public generated schema stays untouched.
internal static class BatchGuardAdmission
{
    internal static string Extend(string source)
    {
        var schema = JsonNode.Parse(source)!.AsObject();
        var operations = schema["oneOf"]!.AsArray();
        void Add(string method, object fields)
        {
            var properties = JsonSerializer.SerializeToNode(fields)!.AsObject();
            var required = properties.Select(field => field.Key).ToArray();
#if CUA_FAST_FORM_GUARD
            // The ordinary form omits this field. Only the explicit three-edit plan extends its budget.
            if (method == "armBatchGuard")
                properties["editCount"] = JsonSerializer.SerializeToNode(new { type = "integer", @const = 3 });
#endif
            operations.Add(JsonSerializer.SerializeToNode(new
            {
                type = "object",
                required = new[] { "id", "method", "params" },
                additionalProperties = false,
                properties = new
                {
                    id = new { type = "string", minLength = 1 },
                    method = new { @const = method },
                    @params = new
                    {
                        type = "object",
                        required,
                        properties,
                        additionalProperties = false,
                    },
                },
            }));
        }

        var guardId = new { type = "string", maxLength = 36, pattern = "^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$" };
        var token = new { type = "string", pattern = "^[a-zA-Z0-9-]{1,64}$" };
        Add("armBatchGuard", new
        {
            appHandle = new { type = "string", maxLength = 256, pattern = @"\S" },
            windowId = new { type = "string", pattern = "^[1-9][0-9]{0,15}$" },
            snapshotId = new { type = "string", minLength = 1, maxLength = 128 },
            durationMs = new { type = "integer", minimum = 1000, maximum = 120000 },
        });
        Add("getBatchGuardStatus", new { guardId });
        Add("cancelBatchGuard", new { guardId, reason = token, category = token });
        Add("disarmBatchGuard", new { guardId });
        return schema.ToJsonString();
    }
}
#endif
