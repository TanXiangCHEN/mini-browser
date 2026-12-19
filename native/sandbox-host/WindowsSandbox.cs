using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using Microsoft.Win32.SafeHandles;

namespace MbxSandboxHost;

public readonly record struct ProbeResult(
    bool AppContainer,
    bool JobObject,
    bool NetworkCapability,
    string Error);

public sealed class WindowsSandbox : IDisposable
{
    private const int ProtocolVersion = 1;
    private const uint FileGenericReadExecute = 0x001200A9;
    private const uint FileGenericReadWriteExecute = 0x001201BF;
    private const uint DaclSecurityInformation = 0x00000004;
    private const uint SeFileObject = 1;
    private const uint GrantAccess = 1;
    private const uint ContainerAndObjectInherit = 0x3;
    private const uint StackSizeZero = 0;
    private const uint StartfUseStdHandles = 0x00000100;
    private const uint CreateSuspended = 0x00000004;
    private const uint CreateUnicodeEnvironment = 0x00000400;
    private const uint CreateNewProcessGroup = 0x00000200;
    private const uint CreateNoWindow = 0x08000000;
    private const uint ExtendedStartupInfoPresent = 0x00080000;
    private const uint InheritHandle = 0x00000001;
    private const ulong ProcThreadAttributeSecurityCapabilities = 0x00020009;
    private const uint JobLimitActiveProcess = 0x00000008;
    private const uint JobLimitProcessMemory = 0x00000100;
    private const uint JobLimitJobMemory = 0x00000200;
    private const uint JobLimitKillOnJobClose = 0x00002000;
    private const uint JobCpuEnable = 0x1;
    private const uint JobCpuHardCap = 0x4;
    private const int JobExtendedInfoClass = 9;
    private const int JobCpuRateInfoClass = 15;
    private const uint WaitObject0 = 0;
    private const uint WaitTimeout = 258;
    private const uint WaitFailed = 0xFFFFFFFF;
    private const uint Infinite = 0xFFFFFFFF;
    private const uint GenericRead = 0x80000000;
    private const uint FileShareReadWrite = 0x00000003;
    private const uint OpenExisting = 3;
    private const uint FileAttributeNormal = 0x80;
    private const uint SeGroupEnabled = 0x4;
    private const int ErrorAlreadyExistsHr = unchecked((int)0x800700B7);

    private readonly SandboxPlan plan;
    private readonly ProtocolWriter writer;
    private readonly string profileName;
    private readonly string aclJournalPath;
    private string profileFolder = "";
    private string workspaceRoot = "";
    private string mirrorRoot = "";
    private string mirrorScratch = "";
    private readonly List<(string Original, string Mirror)> rootMappings = new();
    private readonly Dictionary<string, FileStamp> beforeWorkspace = new(StringComparer.OrdinalIgnoreCase);
    private IntPtr appContainerSid;
    private IntPtr capabilityGroupSids;
    private uint capabilityGroupCount;
    private IntPtr capabilitySids;
    private uint capabilityCount;
    private IntPtr job;
    private IntPtr processHandle;
    private IntPtr threadHandle;
    private readonly List<AclGrant> grants = new();
    private readonly List<Task> pumpTasks = new();
    private readonly CancellationTokenSource heartbeatCancel = new();
    private Task? heartbeatTask;
    private long stdoutBytes;
    private long stderrBytes;
    private bool started;
    private bool disposed;

    private static readonly string JournalDirectory = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "MbxSandboxHost", "journal");

    public WindowsSandbox(SandboxPlan plan, ProtocolWriter writer)
    {
        this.plan = plan;
        this.writer = writer;
        profileName = "MbxSandbox." + Guid.NewGuid().ToString("N");
        aclJournalPath = Path.Combine(JournalDirectory, profileName + ".json");
        ValidatePlan(plan);
        CreateProfile(plan.Network == "on");
        WriteAclJournal();
        GrantFilePolicy(plan);
        PrepareMirror();
        CreateConfiguredJob();
    }

    public static ProbeResult Probe()
    {
        if (!OperatingSystem.IsWindows())
            return new ProbeResult(false, false, false, "Windows required");
        var profile = "MbxSandboxProbe." + Guid.NewGuid().ToString("N");
        IntPtr sid = IntPtr.Zero;
        IntPtr job = IntPtr.Zero;
        bool appContainer = false;
        bool jobObject = false;
        bool network = false;
        string error = "";
        try
        {
            var hr = CreateAppContainerProfile(profile, profile, profile, IntPtr.Zero, 0, out sid);
            appContainer = hr >= 0;
            if (!appContainer) error = HresultMessage(hr);
            if (sid != IntPtr.Zero) FreeSid(sid);
            sid = IntPtr.Zero;
        }
        catch (Exception ex)
        {
            error = ex.Message;
        }
        finally
        {
            if (sid != IntPtr.Zero) FreeSid(sid);
            try { DeleteAppContainerProfile(profile); } catch { }
        }
        try
        {
            network = DeriveCapability("internetClient", out var groups, out var groupCount,
                out var caps, out var capCount);
            FreeCapabilityArray(groups, groupCount);
            FreeCapabilityArray(caps, capCount);
        }
        catch { }
        try
        {
            job = CreateJobObject(IntPtr.Zero, null);
            if (job != IntPtr.Zero)
            {
                ConfigureJob(job, 512, 25);
                jobObject = true;
            }
        }
        catch (Exception ex)
        {
            if (string.IsNullOrEmpty(error)) error = ex.Message;
        }
        finally
        {
            if (job != IntPtr.Zero) CloseHandle(job);
        }
        return new ProbeResult(appContainer, jobObject, network, error);
    }

    public static void RecoverStaleAcls()
    {
        if (!OperatingSystem.IsWindows() || !Directory.Exists(JournalDirectory)) return;
        foreach (var journal in Directory.EnumerateFiles(JournalDirectory, "*.json"))
        {
            try
            {
                var value = JsonSerializer.Deserialize<AclJournal>(File.ReadAllText(journal));
                if (value is null || string.IsNullOrWhiteSpace(value.ProfileName)) continue;
                if (DeriveAppContainerSidFromAppContainerName(value.ProfileName, out var sid) < 0 ||
                    sid == IntPtr.Zero)
                {
                    File.Delete(journal);
                    continue;
                }
                try
                {
                    foreach (var root in value.Roots.Where(Directory.Exists).Distinct(
                                 StringComparer.OrdinalIgnoreCase))
                    {
                        RevokeDirectoryAce(root, sid);
                    }
                }
                finally
                {
                    FreeSid(sid);
                }
                DeleteAppContainerProfile(value.ProfileName);
                File.Delete(journal);
            }
            catch
            {
                // Keep the journal for the next startup if recovery could not complete.
            }
        }
    }

    private void WriteAclJournal()
    {
        Directory.CreateDirectory(JournalDirectory);
        var roots = plan.ReadRoots.Concat(plan.WriteRoots)
            .Where(Directory.Exists)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToArray();
        var json = JsonSerializer.Serialize(new AclJournal(profileName, roots),
            new JsonSerializerOptions { WriteIndented = false });
        var temp = aclJournalPath + ".tmp";
        File.WriteAllText(temp, json);
        File.Move(temp, aclJournalPath, overwrite: true);
    }

    private static void RevokeDirectoryAce(string path, IntPtr sid)
    {
        var error = GetNamedSecurityInfo(path, SeFileObject, DaclSecurityInformation,
            out _, out _, out var oldDacl, out _, out var oldDescriptor);
        if (error != 0) throw new Win32Exception((int)error, "read stale ACL");
        IntPtr newAcl = IntPtr.Zero;
        try
        {
            var entry = new ExplicitAccess
            {
                AccessPermissions = 0,
                AccessMode = 4,
                Inheritance = ContainerAndObjectInherit,
                Trustee = new Trustee
                {
                    MultipleTrusteeOperation = 0,
                    TrusteeForm = 0,
                    TrusteeType = 0,
                    Name = sid,
                },
            };
            error = SetEntriesInAcl(1, new[] { entry }, oldDacl, out newAcl);
            if (error != 0) throw new Win32Exception((int)error, "build stale ACL revocation");
            error = SetNamedSecurityInfo(path, SeFileObject, DaclSecurityInformation,
                IntPtr.Zero, IntPtr.Zero, newAcl, IntPtr.Zero);
            if (error != 0) throw new Win32Exception((int)error, "revoke stale ACL");
        }
        finally
        {
            if (newAcl != IntPtr.Zero) LocalFree(newAcl);
            if (oldDescriptor != IntPtr.Zero) LocalFree(oldDescriptor);
        }
    }

    public void Start()
    {
        if (started) throw new InvalidOperationException("already started");
        started = true;
        var security = new SecurityAttributes
        {
            Length = Marshal.SizeOf<SecurityAttributes>(),
            InheritHandle = true,
        };
        if (!CreatePipe(out var stdoutRead, out var stdoutWrite, ref security, 0))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "stdout pipe");
        if (!CreatePipe(out var stderrRead, out var stderrWrite, ref security, 0))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "stderr pipe");
        SetHandleInformation(stdoutRead, InheritHandle, 0);
        SetHandleInformation(stderrRead, InheritHandle, 0);
        var nul = CreateFile("NUL", GenericRead, FileShareReadWrite, ref security, OpenExisting,
            FileAttributeNormal, IntPtr.Zero);
        if (nul == new IntPtr(-1)) throw new Win32Exception(Marshal.GetLastWin32Error(), "open NUL");

        IntPtr attributeBuffer = IntPtr.Zero;
        IntPtr securityCapabilitiesBuffer = IntPtr.Zero;
        IntPtr environmentBlock = IntPtr.Zero;
        try
        {
            var capabilities = new SecurityCapabilities
            {
                AppContainerSid = appContainerSid,
                Capabilities = capabilitySids,
                CapabilityCount = capabilityCount,
                Reserved = 0,
            };
            UIntPtr attributeSize = UIntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref attributeSize);
            if (attributeSize == UIntPtr.Zero || Marshal.GetLastWin32Error() != 122)
                throw new Win32Exception(Marshal.GetLastWin32Error(), "attribute size");
            attributeBuffer = Marshal.AllocHGlobal(checked((int)attributeSize.ToUInt64()));
            if (!InitializeProcThreadAttributeList(attributeBuffer, 1, 0, ref attributeSize))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "initialize attributes");
            securityCapabilitiesBuffer = Marshal.AllocHGlobal(Marshal.SizeOf<SecurityCapabilities>());
            Marshal.StructureToPtr(capabilities, securityCapabilitiesBuffer, false);
            if (!UpdateProcThreadAttribute(attributeBuffer, 0,
                    new IntPtr((long)ProcThreadAttributeSecurityCapabilities),
                    securityCapabilitiesBuffer, (UIntPtr)Marshal.SizeOf<SecurityCapabilities>(),
                    IntPtr.Zero, IntPtr.Zero))
                throw new Win32Exception(Marshal.GetLastWin32Error(),
                    "security capabilities attribute");

            var startup = new StartupInfoEx
            {
                StartupInfo = new StartupInfo
                {
                    Size = Marshal.SizeOf<StartupInfoEx>(),
                    Flags = StartfUseStdHandles,
                    StdInput = nul,
                    StdOutput = stdoutWrite,
                    StdError = stderrWrite,
                },
                AttributeList = attributeBuffer,
            };
            // The Node adapter launches this helper with the already-scrubbed plan environment.
            // Passing NULL preserves that environment and avoids an invalid custom Unicode block.
            environmentBlock = IntPtr.Zero;
            var commandLine = new StringBuilder(BuildCommandLine(plan.Command, plan.Args));
            var flags = ExtendedStartupInfoPresent | CreateUnicodeEnvironment | CreateSuspended |
                        CreateNewProcessGroup | CreateNoWindow;
            if (!CreateProcess(plan.Command, commandLine, IntPtr.Zero, IntPtr.Zero, true, flags,
                    environmentBlock, plan.Cwd, ref startup, out var processInfo))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "create AppContainer process");
            processHandle = processInfo.Process;
            threadHandle = processInfo.Thread;
            if (!AssignProcessToJobObject(job, processHandle))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "assign process to job");
            if (ResumeThread(threadHandle) == uint.MaxValue)
                throw new Win32Exception(Marshal.GetLastWin32Error(), "resume process");
            CloseHandle(threadHandle);
            threadHandle = IntPtr.Zero;
            CloseHandle(stdoutWrite);
            stdoutWrite = IntPtr.Zero;
            CloseHandle(stderrWrite);
            stderrWrite = IntPtr.Zero;
            writer.Emit(new ProtocolEvent
            {
                Type = "started",
                Pid = processInfo.ProcessId,
                Isolated = true,
                AppContainer = true,
                JobObject = true,
            });
            var stdoutHandle = stdoutRead;
            var stderrHandle = stderrRead;
            pumpTasks.Add(Task.Run(() => PumpPipe(stdoutHandle, "stdout", true)));
            pumpTasks.Add(Task.Run(() => PumpPipe(stderrHandle, "stderr", false)));
            stdoutRead = IntPtr.Zero;
            stderrRead = IntPtr.Zero;
            heartbeatTask = Task.Run(HeartbeatLoopAsync);
        }
        finally
        {
            if (attributeBuffer != IntPtr.Zero)
            {
                DeleteProcThreadAttributeList(attributeBuffer);
                Marshal.FreeHGlobal(attributeBuffer);
            }
            if (securityCapabilitiesBuffer != IntPtr.Zero) Marshal.FreeHGlobal(securityCapabilitiesBuffer);
            if (environmentBlock != IntPtr.Zero) Marshal.FreeHGlobal(environmentBlock);
            if (nul != IntPtr.Zero) CloseHandle(nul);
            if (stdoutWrite != IntPtr.Zero) CloseHandle(stdoutWrite);
            if (stderrWrite != IntPtr.Zero) CloseHandle(stderrWrite);
            if (stdoutRead != IntPtr.Zero) CloseHandle(stdoutRead);
            if (stderrRead != IntPtr.Zero) CloseHandle(stderrRead);
        }
    }

    public int Wait()
    {
        if (processHandle == IntPtr.Zero) throw new InvalidOperationException("process not started");
        var wait = WaitForSingleObject(processHandle, (uint)plan.TimeoutMs);
        if (wait == WaitTimeout)
        {
            writer.Emit(new ProtocolEvent
            {
                Type = "error",
                Code = "SANDBOX_TIMEOUT",
                Message = "sandbox process exceeded wall-clock timeout",
            });
            TerminateJobObject(job, 124);
            WaitForSingleObject(processHandle, Infinite);
        }
        else if (wait == WaitFailed)
        {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "wait process");
        }
        heartbeatCancel.Cancel();
        try { heartbeatTask?.Wait(TimeSpan.FromSeconds(2)); } catch { }
        try { Task.WaitAll(pumpTasks.ToArray(), TimeSpan.FromSeconds(5)); } catch { }
        if (!GetExitCodeProcess(processHandle, out var exitCode))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "exit code");
        try
        {
            SyncWorkspaceBack();
        }
        catch (Exception error)
        {
            writer.Emit(new ProtocolEvent
            {
                Type = "error",
                Code = "SANDBOX_SYNC_FAILED",
                Message = error.Message.Length > 240 ? error.Message[..240] : error.Message,
            });
            exitCode = 97;
        }
        writer.Emit(new ProtocolEvent { Type = "exit", ExitCode = unchecked((int)exitCode) });
        return unchecked((int)exitCode);
    }

    private void PrepareMirror()
    {
        if (string.IsNullOrEmpty(profileFolder))
            throw new InvalidOperationException("AppContainer profile folder unavailable");
        workspaceRoot = plan.WriteRoots.FirstOrDefault(root =>
            plan.ReadRoots.Contains(root, StringComparer.OrdinalIgnoreCase)) ?? plan.Cwd;
        mirrorRoot = Path.Combine(profileFolder, "Work");
        Directory.CreateDirectory(mirrorRoot);
        rootMappings.Add((Path.GetFullPath(workspaceRoot), mirrorRoot));
        CopyDirectory(Path.GetFullPath(workspaceRoot), mirrorRoot);
        SnapshotWorkspace();

        var dependencyIndex = 0;
        foreach (var root in plan.ReadRoots.Distinct(StringComparer.OrdinalIgnoreCase))
        {
            if (IsWithin(rootMappings[0].Original, root) || IsWithin(root, rootMappings[0].Original))
                continue;
            var mirror = Path.Combine(profileFolder, "ReadOnly", "root-" + dependencyIndex++);
            Directory.CreateDirectory(mirror);
            if (Directory.Exists(root)) CopyDirectory(Path.GetFullPath(root), mirror);
            rootMappings.Add((Path.GetFullPath(root), mirror));
        }

        var writeIndex = 0;
        mirrorScratch = Path.Combine(profileFolder, "Scratch");
        Directory.CreateDirectory(mirrorScratch);
        foreach (var root in plan.WriteRoots.Distinct(StringComparer.OrdinalIgnoreCase))
        {
            if (rootMappings.Any(mapping =>
                    string.Equals(mapping.Original, Path.GetFullPath(root), StringComparison.OrdinalIgnoreCase)))
                continue;
            var mirror = Path.Combine(profileFolder, "Writable", "root-" + writeIndex++);
            Directory.CreateDirectory(mirror);
            if (Directory.Exists(root)) CopyDirectory(Path.GetFullPath(root), mirror);
            rootMappings.Add((Path.GetFullPath(root), mirror));
            if (writeIndex == 1) mirrorScratch = mirror;
        }
        rootMappings.Sort((left, right) => right.Original.Length.CompareTo(left.Original.Length));

        plan.Cwd = MapString(plan.Cwd);
        plan.Command = MapString(plan.Command);
        plan.Args = plan.Args.Select(MapString).ToList();
        plan.Env = plan.Env.ToDictionary(pair => pair.Key, pair => MapString(pair.Value),
            StringComparer.OrdinalIgnoreCase);
        plan.Env["TEMP"] = mirrorScratch;
        plan.Env["TMP"] = mirrorScratch;
        if (plan.Env.TryGetValue("npm_config_cache", out var cache))
            plan.Env["npm_config_cache"] = MapString(cache);
    }

    private string MapString(string value)
    {
        if (string.IsNullOrEmpty(value)) return value;
        var result = value;
        foreach (var mapping in rootMappings)
        {
            if (string.Equals(result, mapping.Original, StringComparison.OrdinalIgnoreCase))
                return mapping.Mirror;
            var prefix = mapping.Original.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            if (result.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                return Path.Combine(mapping.Mirror, result[prefix.Length..]);
            result = result.Replace(mapping.Original, mapping.Mirror, StringComparison.OrdinalIgnoreCase);
        }
        return result;
    }

    private static bool IsWithin(string root, string target)
    {
        var fullRoot = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar);
        var fullTarget = Path.GetFullPath(target).TrimEnd(Path.DirectorySeparatorChar);
        return string.Equals(fullRoot, fullTarget, StringComparison.OrdinalIgnoreCase) ||
               fullTarget.StartsWith(fullRoot + Path.DirectorySeparatorChar,
                   StringComparison.OrdinalIgnoreCase);
    }

    private static void CopyDirectory(string source, string destination)
    {
        Directory.CreateDirectory(destination);
        foreach (var directory in Directory.EnumerateDirectories(source, "*", SearchOption.AllDirectories))
        {
            if ((File.GetAttributes(directory) & FileAttributes.ReparsePoint) != 0) continue;
            var rel = Path.GetRelativePath(source, directory);
            Directory.CreateDirectory(Path.Combine(destination, rel));
        }
        foreach (var file in Directory.EnumerateFiles(source, "*", SearchOption.AllDirectories))
        {
            if ((File.GetAttributes(file) & FileAttributes.ReparsePoint) != 0) continue;
            var rel = Path.GetRelativePath(source, file);
            var target = Path.Combine(destination, rel);
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            File.Copy(file, target, overwrite: true);
            File.SetLastWriteTimeUtc(target, File.GetLastWriteTimeUtc(file));
        }
    }

    private void SnapshotWorkspace()
    {
        beforeWorkspace.Clear();
        foreach (var file in Directory.EnumerateFiles(workspaceRoot, "*", SearchOption.AllDirectories))
        {
            if ((File.GetAttributes(file) & FileAttributes.ReparsePoint) != 0) continue;
            var rel = Path.GetRelativePath(workspaceRoot, file);
            beforeWorkspace[rel] = Stamp(file);
        }
    }

    private void SyncWorkspaceBack()
    {
        var conflicts = new List<string>();
        var mirrorFiles = Directory.EnumerateFiles(mirrorRoot, "*", SearchOption.AllDirectories)
            .Where(file => (File.GetAttributes(file) & FileAttributes.ReparsePoint) == 0)
            .ToDictionary(file => Path.GetRelativePath(mirrorRoot, file), StringComparer.OrdinalIgnoreCase);

        foreach (var pair in mirrorFiles)
        {
            var rel = pair.Key;
            var target = Path.Combine(workspaceRoot, rel);
            var existedBefore = beforeWorkspace.TryGetValue(rel, out var beforeStamp);
            var existsNow = File.Exists(target);
            if (existedBefore && (!existsNow || Stamp(target) != beforeStamp))
            {
                conflicts.Add(rel);
                continue;
            }
            if (!existedBefore && existsNow)
            {
                conflicts.Add(rel);
                continue;
            }
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            File.Copy(pair.Value, target, overwrite: true);
            File.SetLastWriteTimeUtc(target, File.GetLastWriteTimeUtc(pair.Value));
        }

        foreach (var pair in beforeWorkspace)
        {
            if (mirrorFiles.ContainsKey(pair.Key)) continue;
            var target = Path.Combine(workspaceRoot, pair.Key);
            if (!File.Exists(target)) continue;
            if (Stamp(target) != pair.Value)
            {
                conflicts.Add(pair.Key);
                continue;
            }
            File.Delete(target);
        }
        if (conflicts.Count > 0)
            throw new IOException("workspace changed concurrently: " + string.Join(",", conflicts.Take(8)));
    }

    private static FileStamp Stamp(string file)
    {
        var info = new FileInfo(file);
        return new FileStamp(info.Length, info.LastWriteTimeUtc.Ticks);
    }

    private void CreateProfile(bool networkOn)
    {
        if (networkOn)
        {
            if (!DeriveCapability("internetClient", out capabilityGroupSids, out capabilityGroupCount,
                    out capabilitySids, out capabilityCount))
                throw new InvalidOperationException("internetClient capability unavailable");
        }
        var hr = CreateAppContainerProfile(profileName, profileName, profileName,
            capabilitySids, capabilityCount, out appContainerSid);
        if (hr == ErrorAlreadyExistsHr)
        {
            hr = DeriveAppContainerSidFromAppContainerName(profileName, out appContainerSid);
        }
        if (hr < 0 || appContainerSid == IntPtr.Zero)
            throw new InvalidOperationException("CreateAppContainerProfile: " + HresultMessage(hr));
        var sidString = new SecurityIdentifier(appContainerSid).Value;
        if (GetAppContainerFolderPath(sidString, out var folderPtr) >= 0 && folderPtr != IntPtr.Zero)
        {
            var folder = Marshal.PtrToStringUni(folderPtr) ?? "";
            CoTaskMemFree(folderPtr);
            if (folder.Length > 0)
            {
                profileFolder = folder;
                Directory.CreateDirectory(folder);
                Environment.SetEnvironmentVariable("LOCALAPPDATA", folder);
                Environment.SetEnvironmentVariable("APPDATA", folder);
                var profileTemp = Path.Combine(folder, "Temp");
                Directory.CreateDirectory(profileTemp);
                Environment.SetEnvironmentVariable("TEMP", profileTemp);
                Environment.SetEnvironmentVariable("TMP", profileTemp);
            }
        }
    }

    private void CreateConfiguredJob()
    {
        job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "create job");
        ConfigureJob(job, plan.MemoryMb, plan.CpuPercent);
    }

    private void GrantFilePolicy(SandboxPlan value)
    {
        var roots = new Dictionary<string, uint>(StringComparer.OrdinalIgnoreCase);
        foreach (var root in value.ReadRoots)
            roots[root] = FileGenericReadExecute;
        foreach (var root in value.WriteRoots)
            roots[root] = FileGenericReadWriteExecute;
        foreach (var pair in roots) grants.Add(GrantDirectory(pair.Key, pair.Value));
    }

    private AclGrant GrantDirectory(string path, uint accessMask)
    {
        var error = GetNamedSecurityInfo(path, SeFileObject, DaclSecurityInformation,
            out _, out _, out var oldDacl, out _, out var oldDescriptor);
        if (error != 0) throw new Win32Exception((int)error, "read ACL: " + path);
        IntPtr newAcl = IntPtr.Zero;
        try
        {
            var entry = new ExplicitAccess
            {
                AccessPermissions = accessMask,
                AccessMode = GrantAccess,
                Inheritance = ContainerAndObjectInherit,
                Trustee = new Trustee
                {
                    MultipleTrusteeOperation = 0,
                    TrusteeForm = 0,
                    TrusteeType = 0,
                    Name = appContainerSid,
                },
            };
            error = SetEntriesInAcl(1, new[] { entry }, oldDacl, out newAcl);
            if (error != 0) throw new Win32Exception((int)error, "merge ACL: " + path);
            error = SetNamedSecurityInfo(path, SeFileObject, DaclSecurityInformation,
                IntPtr.Zero, IntPtr.Zero, newAcl, IntPtr.Zero);
            if (error != 0) throw new Win32Exception((int)error, "set ACL: " + path);
            return new AclGrant(path, oldDacl, oldDescriptor, newAcl);
        }
        catch
        {
            if (newAcl != IntPtr.Zero) LocalFree(newAcl);
            if (oldDescriptor != IntPtr.Zero) LocalFree(oldDescriptor);
            throw;
        }
    }

    private void PumpPipe(IntPtr handle, string stream, bool stdout)
    {
        using var safe = new SafeFileHandle(handle, ownsHandle: true);
        using var file = new FileStream(safe, FileAccess.Read, 16 * 1024, isAsync: false);
        var buffer = new byte[16 * 1024];
        while (true)
        {
            int read;
            try { read = file.Read(buffer, 0, buffer.Length); }
            catch { break; }
            if (read <= 0) break;
            var current = stdout ? Interlocked.Read(ref stdoutBytes) : Interlocked.Read(ref stderrBytes);
            var accepted = (int)Math.Max(0, Math.Min(read, plan.MaxOutputBytes - current));
            if (accepted > 0)
            {
                var encoded = Convert.ToBase64String(buffer, 0, accepted);
                writer.Emit(new ProtocolEvent { Type = stream, Data = encoded });
                if (stdout) Interlocked.Add(ref stdoutBytes, accepted);
                else Interlocked.Add(ref stderrBytes, accepted);
            }
        }
    }

    private async Task HeartbeatLoopAsync()
    {
        while (!heartbeatCancel.IsCancellationRequested)
        {
            try { await Task.Delay(2000, heartbeatCancel.Token); }
            catch (OperationCanceledException) { break; }
            if (heartbeatCancel.IsCancellationRequested) break;
            writer.Emit(new ProtocolEvent
            {
                Type = "heartbeat",
                At = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            });
        }
    }

    private static void ConfigureJob(IntPtr jobHandle, int memoryMb, int cpuPercent)
    {
        var memory = (ulong)Math.Max(64, memoryMb) * 1024UL * 1024UL;
        var extended = new JobObjectExtendedLimitInformation
        {
            BasicLimitInformation = new JobObjectBasicLimitInformation
            {
                LimitFlags = JobLimitActiveProcess | JobLimitProcessMemory | JobLimitJobMemory |
                             JobLimitKillOnJobClose,
                ActiveProcessLimit = 16,
            },
            ProcessMemoryLimit = memory,
            JobMemoryLimit = memory * 4,
        };
        var size = Marshal.SizeOf<JobObjectExtendedLimitInformation>();
        var ptr = Marshal.AllocHGlobal(size);
        try
        {
            Marshal.StructureToPtr(extended, ptr, false);
            if (!SetInformationJobObject(jobHandle, JobExtendedInfoClass, ptr, (uint)size))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "extended job limits");
        }
        finally { Marshal.FreeHGlobal(ptr); }
        var cpu = new JobObjectCpuRateControlInformation
        {
            ControlFlags = JobCpuEnable | JobCpuHardCap,
            CpuRate = (uint)(Math.Max(1, Math.Min(cpuPercent, 100)) * 100),
        };
        var cpuSize = Marshal.SizeOf<JobObjectCpuRateControlInformation>();
        var cpuPtr = Marshal.AllocHGlobal(cpuSize);
        try
        {
            Marshal.StructureToPtr(cpu, cpuPtr, false);
            if (!SetInformationJobObject(jobHandle, JobCpuRateInfoClass, cpuPtr, (uint)cpuSize))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CPU job limit");
        }
        finally { Marshal.FreeHGlobal(cpuPtr); }
    }

    private static void ValidatePlan(SandboxPlan value)
    {
        if (!Path.IsPathFullyQualified(value.Cwd) || !Path.IsPathFullyQualified(value.Command))
            throw new InvalidDataException("cwd and command must be absolute");
        if (value.Args.Count > 64 || value.ReadRoots.Count > 64 || value.WriteRoots.Count > 64)
            throw new InvalidDataException("sandbox plan exceeds bounds");
        if (!new[] { "off", "allowlist", "on" }.Contains(value.Network))
            throw new InvalidDataException("invalid network mode");
        value.TimeoutMs = Math.Clamp(value.TimeoutMs, 10, 10 * 60 * 1000);
        value.MemoryMb = Math.Clamp(value.MemoryMb, 64, 8192);
        value.CpuPercent = Math.Clamp(value.CpuPercent, 1, 100);
        value.MaxOutputBytes = Math.Clamp(value.MaxOutputBytes, 1024, 1024 * 1024);
    }

    private static IntPtr BuildEnvironmentBlock(Dictionary<string, string> environment)
    {
        var block = string.Join('\0', environment
            .OrderBy(pair => pair.Key, StringComparer.OrdinalIgnoreCase)
            .Select(pair => pair.Key + "=" + pair.Value)) + "\0\0";
        return Marshal.StringToHGlobalUni(block);
    }

    private static string BuildCommandLine(string command, IEnumerable<string> args)
    {
        return string.Join(' ', new[] { Quote(command) }.Concat(args.Select(Quote)));
    }

    private static string Quote(string value)
    {
        if (value.Length == 0) return "\"\"";
        if (!value.Any(ch => char.IsWhiteSpace(ch) || ch == '"')) return value;
        var result = new StringBuilder("\"");
        var slashes = 0;
        foreach (var ch in value)
        {
            if (ch == '\\') { slashes++; continue; }
            if (ch == '"')
            {
                result.Append('\\', slashes * 2 + 1);
                result.Append('"');
                slashes = 0;
            }
            else
            {
                result.Append('\\', slashes);
                slashes = 0;
                result.Append(ch);
            }
        }
        result.Append('\\', slashes * 2);
        result.Append('"');
        return result.ToString();
    }

    private static bool DeriveCapability(string name, out IntPtr groups, out uint groupCount,
        out IntPtr capabilities, out uint capabilityCount)
    {
        if (!DeriveCapabilitySidsFromName(name, out groups, out groupCount, out capabilities,
                out capabilityCount) || capabilities == IntPtr.Zero || capabilityCount == 0)
            return false;
        var entry = Marshal.PtrToStructure<SidAndAttributes>(capabilities);
        return entry.Sid != IntPtr.Zero;
    }

    private static void FreeCapabilityArray(IntPtr array, uint count)
    {
        if (array == IntPtr.Zero) return;
        var size = Marshal.SizeOf<SidAndAttributes>();
        for (var index = 0; index < count; index++)
        {
            var entry = Marshal.PtrToStructure<SidAndAttributes>(IntPtr.Add(array, index * size));
            if (entry.Sid != IntPtr.Zero) LocalFree(entry.Sid);
        }
        LocalFree(array);
    }

    private static string HresultMessage(int hr) => $"0x{hr:X8}";

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        heartbeatCancel.Cancel();
        if (job != IntPtr.Zero) TerminateJobObject(job, 137);
        var restoreOk = true;
        foreach (var grant in grants.AsEnumerable().Reverse())
        {
            try
            {
                var error = SetNamedSecurityInfo(grant.Path, SeFileObject, DaclSecurityInformation,
                    IntPtr.Zero, IntPtr.Zero, grant.OldDacl, IntPtr.Zero);
                if (error != 0) restoreOk = false;
            }
            catch { restoreOk = false; }
            if (grant.NewAcl != IntPtr.Zero) LocalFree(grant.NewAcl);
            if (grant.OldDescriptor != IntPtr.Zero) LocalFree(grant.OldDescriptor);
        }
        grants.Clear();
        if (threadHandle != IntPtr.Zero) CloseHandle(threadHandle);
        threadHandle = IntPtr.Zero;
        if (processHandle != IntPtr.Zero) CloseHandle(processHandle);
        processHandle = IntPtr.Zero;
        if (job != IntPtr.Zero) CloseHandle(job);
        job = IntPtr.Zero;
        if (appContainerSid != IntPtr.Zero) FreeSid(appContainerSid);
        appContainerSid = IntPtr.Zero;
        FreeCapabilityArray(capabilityGroupSids, capabilityGroupCount);
        capabilityGroupSids = IntPtr.Zero;
        capabilityGroupCount = 0;
        FreeCapabilityArray(capabilitySids, capabilityCount);
        capabilitySids = IntPtr.Zero;
        capabilityCount = 0;
        try { DeleteAppContainerProfile(profileName); } catch { }
        if (restoreOk)
        {
            try { File.Delete(aclJournalPath); } catch { }
        }
        heartbeatCancel.Dispose();
    }

    private sealed record AclGrant(string Path, IntPtr OldDacl, IntPtr OldDescriptor, IntPtr NewAcl);

    private readonly record struct FileStamp(long Length, long LastWriteTicks);
    private sealed record AclJournal(string ProfileName, string[] Roots);

    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityAttributes
    {
        public int Length;
        public bool InheritHandle;
        public IntPtr SecurityDescriptor;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SidAndAttributes
    {
        public IntPtr Sid;
        public uint Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityCapabilities
    {
        public IntPtr AppContainerSid;
        public IntPtr Capabilities;
        public uint CapabilityCount;
        public uint Reserved;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Trustee
    {
        public IntPtr MultipleTrustee;
        public uint MultipleTrusteeOperation;
        public uint TrusteeForm;
        public uint TrusteeType;
        public IntPtr Name;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExplicitAccess
    {
        public uint AccessPermissions;
        public uint AccessMode;
        public uint Inheritance;
        public Trustee Trustee;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfo
    {
        public int Size;
        public IntPtr Reserved;
        public IntPtr Desktop;
        public IntPtr Title;
        public int X;
        public int Y;
        public int XSize;
        public int YSize;
        public int XCountChars;
        public int YCountChars;
        public int FillAttribute;
        public uint Flags;
        public short ShowWindow;
        public short Reserved2;
        public IntPtr Reserved2Pointer;
        public IntPtr StdInput;
        public IntPtr StdOutput;
        public IntPtr StdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfoEx
    {
        public StartupInfo StartupInfo;
        public IntPtr AttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInformation
    {
        public IntPtr Process;
        public IntPtr Thread;
        public int ProcessId;
        public int ThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobObjectBasicLimitInformation
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IoCounters
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobObjectExtendedLimitInformation
    {
        public JobObjectBasicLimitInformation BasicLimitInformation;
        public IoCounters IoInfo;
        public ulong ProcessMemoryLimit;
        public ulong JobMemoryLimit;
        public ulong PeakProcessMemoryUsed;
        public ulong PeakJobMemoryUsed;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobObjectCpuRateControlInformation
    {
        public uint ControlFlags;
        public uint CpuRate;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CreatePipe(out IntPtr read, out IntPtr write,
        ref SecurityAttributes attributes, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateFile(string name, uint desiredAccess, uint shareMode,
        ref SecurityAttributes attributes, uint creationDisposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr LocalFree(IntPtr memory);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string? name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(IntPtr job, uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags,
        ref UIntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute,
        IntPtr value, UIntPtr size, IntPtr previous, IntPtr returnSize);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcess(string applicationName, StringBuilder commandLine,
        IntPtr processAttributes, IntPtr threadAttributes, bool inheritHandles, uint flags,
        IntPtr environment, string currentDirectory, ref StartupInfoEx startupInfo,
        out ProcessInformation processInformation);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    private static extern int CreateAppContainerProfile(string name, string displayName,
        string description, IntPtr capabilities, uint capabilityCount, out IntPtr sid);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    private static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    private static extern int DeleteAppContainerProfile(string name);
    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    private static extern int GetAppContainerFolderPath(string sid, out IntPtr path);
    [DllImport("ole32.dll")]
    private static extern void CoTaskMemFree(IntPtr memory);
    [DllImport("advapi32.dll")]
    private static extern IntPtr FreeSid(IntPtr sid);
    [DllImport("kernelbase.dll", CharSet = CharSet.Unicode)]
    private static extern bool DeriveCapabilitySidsFromName(string capabilityName,
        out IntPtr groupSids, out uint groupSidCount, out IntPtr capabilitySids,
        out uint capabilitySidCount);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern uint GetNamedSecurityInfo(string name, uint objectType, uint securityInfo,
        out IntPtr owner, out IntPtr group, out IntPtr dacl, out IntPtr sacl,
        out IntPtr securityDescriptor);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern uint SetEntriesInAcl(uint count, ExplicitAccess[] entries, IntPtr oldAcl,
        out IntPtr newAcl);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern uint SetNamedSecurityInfo(string name, uint objectType, uint securityInfo,
        IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl);
}
