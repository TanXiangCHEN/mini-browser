using System.Text.Json;
using System.Text.Json.Serialization;

namespace MbxSandboxHost;

public sealed class SandboxPlan
{
    public string Cwd { get; set; } = "";
    public string Command { get; set; } = "";
    public List<string> Args { get; set; } = new();
    public Dictionary<string, string> Env { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    public List<string> ReadRoots { get; set; } = new();
    public List<string> WriteRoots { get; set; } = new();
    public string Network { get; set; } = "off";
    public int TimeoutMs { get; set; } = 120_000;
    public int MemoryMb { get; set; } = 1024;
    public int CpuPercent { get; set; } = 50;
    public int MaxOutputBytes { get; set; } = 1024 * 1024;
}

public sealed class ProtocolEvent
{
    [JsonPropertyName("type")]
    public string Type { get; set; } = "";
    [JsonPropertyName("protocolVersion")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? ProtocolVersion { get; set; }
    [JsonPropertyName("appContainer")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? AppContainer { get; set; }
    [JsonPropertyName("jobObject")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? JobObject { get; set; }
    [JsonPropertyName("networkCapability")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? NetworkCapability { get; set; }
    [JsonPropertyName("isolated")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? Isolated { get; set; }
    [JsonPropertyName("pid")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? Pid { get; set; }
    [JsonPropertyName("data")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Data { get; set; }
    [JsonPropertyName("exitCode")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? ExitCode { get; set; }
    [JsonPropertyName("code")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Code { get; set; }
    [JsonPropertyName("message")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Message { get; set; }
    [JsonPropertyName("at")]
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public long? At { get; set; }
}

public sealed class ProtocolWriter
{
    private static readonly JsonSerializerOptions Options = new()
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };
    private readonly object sync = new();

    public void Emit(ProtocolEvent value)
    {
        var line = JsonSerializer.Serialize(value, Options);
        lock (sync)
        {
            Console.Out.WriteLine(line);
            Console.Out.Flush();
        }
    }

    public static SandboxPlan ReadPlan()
    {
        var line = Console.In.ReadLine();
        if (string.IsNullOrWhiteSpace(line)) throw new InvalidDataException("missing run plan");
        return JsonSerializer.Deserialize<SandboxPlan>(line, new JsonSerializerOptions
        {
            PropertyNameCaseInsensitive = true,
        }) ?? throw new InvalidDataException("invalid run plan");
    }
}
