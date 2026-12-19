using System.Text;
using MbxSandboxHost;

Console.OutputEncoding = new UTF8Encoding(false);
Console.InputEncoding = Encoding.UTF8;
var writer = new ProtocolWriter();
try
{
    WindowsSandbox.RecoverStaleAcls();
}
catch (Exception error)
{
    Console.Error.WriteLine("stale ACL recovery failed: " + error.Message);
}

if (args.Length == 1 && args[0] == "probe")
{
    var result = WindowsSandbox.Probe();
    writer.Emit(new ProtocolEvent
    {
        Type = "probe",
        ProtocolVersion = 1,
        AppContainer = result.AppContainer,
        JobObject = result.JobObject,
        NetworkCapability = result.NetworkCapability,
        Isolated = result.AppContainer && result.JobObject,
        Message = result.Error,
    });
    return result.AppContainer && result.JobObject ? 0 : 2;
}

if (args.Length != 1 || args[0] != "run")
{
    writer.Emit(new ProtocolEvent
    {
        Type = "error",
        Code = "BAD_COMMAND",
        Message = "usage: mbx-sandbox-host probe|run",
    });
    return 64;
}

writer.Emit(new ProtocolEvent { Type = "handshake", ProtocolVersion = 1 });
try
{
    var plan = ProtocolWriter.ReadPlan();
    using var runner = new WindowsSandbox(plan, writer);
    runner.Start();
    return runner.Wait();
}
catch (Exception error)
{
    var message = error is System.ComponentModel.Win32Exception win32
        ? $"{error.Message} (Win32 {win32.NativeErrorCode})"
        : error.Message;
    writer.Emit(new ProtocolEvent
    {
        Type = "error",
        Code = "SANDBOX_START_FAILED",
        Message = message.Length > 240 ? message[..240] : message,
    });
    return 1;
}
