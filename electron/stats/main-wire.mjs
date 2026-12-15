/**
 * 匿名使用统计的主进程接线：与 P3 崩溃上报同一套守卫写法。
 *
 * 为什么单独成模块：main.mjs 有行数契约，这里只做主进程侧的状态与 IPC，
 * 主进程只留一次 setup 调用。渲染层拿不到原始累计数据以外的任何东西，
 * 也不能把任意字符串塞进统计（模块名与端点都由 collector 校验）。
 *
 * 外发纪律：默认关闭；只有「显式开启 + 用户填了合法端点」才会发；
 * 自动上报每 20 小时最多一次，失败静默，绝不阻塞启动。
 */
import { join } from "node:path";
import { createUsageStats } from "./collector.mjs";

const DENY = { ok: false, error: "untrusted sender" };
const AUTO_FLUSH_MS = 20 * 60 * 60 * 1000;

export function setupUsageStats({
  ipcMain,
  app,
  proc = process,
  assertTrustedSender = null,
  dir = null,
} = {}) {
  if (!ipcMain || !app) throw new Error("stats: 缺少 ipcMain / app");
  const usage = createUsageStats({
    dir: dir || join(app.getPath("userData"), "stats"),
    version: app.getVersion(),
    platform: proc.platform,
  });

  const trusted = (event) =>
    typeof assertTrustedSender === "function" ? assertTrustedSender(event) : { ok: true };
  const register = (name, fn) => {
    ipcMain.handle(name, async (event, arg) => {
      const verdict = trusted(event);
      if (!verdict.ok) return { ...DENY, error: verdict.error || DENY.error };
      try {
        return await fn(arg || {});
      } catch (e) {
        return { ok: false, error: e?.message || String(e) };
      }
    });
  };

  register("stats:status", () => usage.status());
  register("stats:configure", (patch) =>
    usage.configure({ enabled: patch.enabled === true, endpoint: patch.endpoint }),
  );
  register("stats:hit", (patch) => usage.recordModule(patch.module));
  register("stats:flush", () => usage.flush());
  register("stats:clear", () => usage.clear());

  // 打开次数：每个进程启动只记一次；关闭态内部直接跳过，不产生任何写盘
  usage.recordOpen();

  const s = usage.status();
  const stale = Date.now() - s.lastSentAt > AUTO_FLUSH_MS;
  if (s.enabled && s.hasEndpoint && stale) void usage.flush();

  console.log(
    `[stats] 已加载 · 匿名使用统计 ${s.enabled ? "已开启（仅本机累计）" : "默认关闭（零采集）"} · 活跃 ${s.activeDayCount} 天 · 外发 ${s.hasEndpoint ? "已配端点" : "未配端点（零外发）"}`,
  );
  return usage;
}
