/**
 * D-08 多屏构造探针（只读，不改显示配置）
 *
 * 目的：先如实查清"本机能否变成两块活动屏幕"，再决定是否值得继续。
 * 只有 Windows DisplayConfig 里存在**未激活但可用的显示目标**，才有构造余地。
 *
 * 输出：QueryDisplayConfig 看到的所有路径与源，标注 attach 状态。
 * 不写注册表、不调 ChangeDisplaySettings，避免把机器搞成不可显示状态。
 */
import { spawnSync } from 'node:child_process';

const PS = String.raw`
$code = @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public class DcProbe {
  [StructLayout(LayoutKind.Sequential)]
  public struct LUID { public uint LowPart; public int HighPart; }

  [StructLayout(LayoutKind.Sequential)]
  public struct DISPLAYCONFIG_PATH_SOURCE_INFO {
    public LUID adapterId;
    public uint id;
    public uint modeInfoIdx;
    public uint statusFlags;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct DISPLAYCONFIG_PATH_TARGET_INFO {
    public LUID adapterId;
    public uint id;
    public uint modeInfoIdx;
    public uint outputTechnology;
    public uint rotation;
    public uint scaling;
    public uint refreshRateNumerator;
    public uint refreshRateDenominator;
    public uint scanLineOrdering;
    public int targetAvailable;
    public uint statusFlags;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct DISPLAYCONFIG_PATH_INFO {
    public DISPLAYCONFIG_PATH_SOURCE_INFO sourceInfo;
    public DISPLAYCONFIG_PATH_TARGET_INFO targetInfo;
    public uint flags;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct DISPLAYCONFIG_MODE_INFO {
    public uint infoType;
    public uint id;
    public LUID adapterId;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct DISPLAYCONFIG_DEVICE_INFO_HEADER {
    public uint type;
    public uint size;
    public LUID adapterId;
    public uint id;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct DISPLAYCONFIG_TARGET_DEVICE_NAME {
    public DISPLAYCONFIG_DEVICE_INFO_HEADER header;
    public uint flags;
    public uint outputTechnology;
    public ushort edidManufactureId;
    public ushort edidProductCodeId;
    public uint connectorInstance;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string monitorFriendlyDeviceName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string monitorDevicePath;
  }

  const uint QDC_ALL_PATHS = 1;
  const uint QDC_ONLY_ACTIVE_PATHS = 2;
  const uint GET_TARGET_NAME = 2;
  const uint FLAG_ACTIVE = 1;
  const uint FLAG_PATH_ACTIVE = 1;
  const int ERROR_SUCCESS = 0;

  [DllImport("user32.dll")]
  public static extern int GetDisplayConfigBufferSizes(uint flags, out uint numPaths, out uint numModes);

  [DllImport("user32.dll")]
  public static extern int QueryDisplayConfig(uint flags, ref uint numPaths, [Out] DISPLAYCONFIG_PATH_INFO[] paths, ref uint numModes, [Out] DISPLAYCONFIG_MODE_INFO[] modes, IntPtr currentTopologyId);

  [DllImport("user32.dll")]
  public static extern int DisplayConfigGetDeviceInfo(ref DISPLAYCONFIG_TARGET_DEVICE_NAME requestPacket);

  public static string Probe() {
    uint numPaths, numModes;
    int err = GetDisplayConfigBufferSizes(QDC_ALL_PATHS, out numPaths, out numModes);
    if (err != 0) return "ERR:GetDisplayConfigBufferSizes=" + err;

    var paths = new DISPLAYCONFIG_PATH_INFO[numPaths];
    var modes = new DISPLAYCONFIG_MODE_INFO[numModes];
    err = QueryDisplayConfig(QDC_ALL_PATHS, ref numPaths, paths, ref numModes, modes, IntPtr.Zero);
    if (err != 0) return "ERR:QueryDisplayConfig=" + err;

    var sb = new StringBuilder();
    sb.Append("PATHS=" + numPaths + "\n");
    for (int i = 0; i < numPaths; i++) {
      var p = paths[i];
      var req = new DISPLAYCONFIG_TARGET_DEVICE_NAME();
      req.header.type = GET_TARGET_NAME;
      req.header.size = (uint)Marshal.SizeOf(typeof(DISPLAYCONFIG_TARGET_DEVICE_NAME));
      req.header.adapterId = p.targetInfo.adapterId;
      req.header.id = p.targetInfo.id;
      int e2 = DisplayConfigGetDeviceInfo(ref req);
      string name = (e2 == 0) ? req.monitorFriendlyDeviceName : ("<err " + e2 + ">");
      string devicePath = (e2 == 0) ? req.monitorDevicePath : "";
      int targetActive = (p.targetInfo.statusFlags & FLAG_ACTIVE) != 0 ? 1 : 0;
      int pathActive = (p.flags & FLAG_PATH_ACTIVE) != 0 ? 1 : 0;
      int avail = p.targetInfo.targetAvailable != 0 ? 1 : 0;
      sb.Append("path" + i + "|source=" + p.sourceInfo.id +
        "|target=" + p.targetInfo.id +
        "|targetActive=" + targetActive +
        "|pathActive=" + pathActive +
        "|available=" + avail +
        "|tech=" + p.targetInfo.outputTechnology +
        "|name=" + name + "\n");
    }
    return sb.ToString();
  }
}
"@
Add-Type -TypeDefinition $code
[DcProbe]::Probe()
`;

const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', PS], {
  encoding: 'utf8',
  timeout: 90000,
});

const raw = String(r.stdout || '').trim();
const lines = raw.split(/\r?\n/);
const pathsHeader = lines.find((l) => l.startsWith('PATHS=')) || '';
const total = Number(pathsHeader.replace('PATHS=', '')) || 0;
const entries = lines
  .filter((l) => l.startsWith('path'))
  .map((l) => {
    const kv = {};
    // 'path0|source=..|target=..' 的第一个分段没有 '='，曾因此把整串塞进 kv['path'+...] 导致键错乱
    const segs = l.split('|');
    kv.pathIndex = segs[0].replace('path', '');
    for (const seg of segs.slice(1)) {
      const i = seg.indexOf('=');
      if (i > 0) kv[seg.slice(0, i)] = seg.slice(i + 1);
    }
    return kv;
  });

const active = entries.filter((e) => e.targetActive === '1' || e.pathActive === '1');
const available = entries.filter((e) => e.available === '1');
const inactiveButAvailable = available.filter(
  (e) => !(e.targetActive === '1' || e.pathActive === '1'),
);

const summary = {
  totalPaths: total,
  activeCount: active.length,
  availableCount: available.length,
  inactiveAvailableCount: inactiveButAvailable.length,
  raw: raw.split(/\r?\n/).slice(0, 60),
};

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(
    `DisplayConfig 路径=${total} 活动=${active.length} 可用=${available.length} 可用但未激活=${inactiveButAvailable.length}`,
  );
  for (const e of entries) {
    console.log(
      `  path${e.pathIndex} target=${e.target} active=${e.targetActive} avail=${e.available} name=${e.name}`,
    );
  }
}
