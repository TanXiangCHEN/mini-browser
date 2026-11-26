/**
 * 安装产物验收的统一「缺产物」处理。
 *
 * 背景：`installed:check` / `installed:desktop` / `installed:mcp` 都断言
 * `release/win-unpacked/resources/app` 存在。干净 clone（CI）上必然没有打包产物，
 * 于是这三个脚本**必然失败**——这也是它们此前一直无法纳入 CI 的直接原因。
 *
 * 但「没有产物」不等于「产品坏了」。正确处理是**明确跳过**，并且：
 *   1. 不能伪装成 PASS（否则又回到「绿了但其实没验」的老问题）；
 *   2. 不能误红（否则 CI 永远红，人就开始忽略它）。
 *
 * 因此约定一个专用退出码 `SKIP_EXIT = 78`（源自 sysexits 的 EX_CONFIG）：
 *   - 0   通过
 *   - 78  跳过（缺产物），verify-all 会显示为 [SKIP] 且不计入失败
 *   - 其他 失败
 * 78 不是 0，所以任何**不解析**的消费方都不会把它误认成成功。
 *
 * release 档可用 `CHECK_INSTALL_REQUIRE=1` 强制「缺产物即失败」，
 * 避免发版流程在产物缺失时悄悄跳过。
 */
import { existsSync } from 'node:fs';

export const SKIP_EXIT = 78;

/** 发版 / 验收档：要求产物必须在场，缺了就算失败 */
export const REQUIRE_ARTIFACT = ['1', 'true', 'yes'].includes(
  String(process.env.CHECK_INSTALL_REQUIRE || '').toLowerCase(),
);

/**
 * 检查必需路径；缺失时按约定跳过（或强制失败）。
 * @param {string} tag       脚本标识，如 'installed:check'
 * @param {Array<[string,string]>} pairs  [路径, 人话说明]
 */
export function requireArtifacts(tag, pairs) {
  const missing = pairs.filter(([p]) => !existsSync(p));
  if (!missing.length) return;
  const lines = missing.map(([p, why]) => `  · 缺失 ${why}：${p}`);
  if (REQUIRE_ARTIFACT) {
    console.error(`[${tag}] 产物缺失，且 CHECK_INSTALL_REQUIRE=1 要求必须在场：`);
    for (const l of lines) console.error(l);
    process.exit(1);
  }
  console.log(`[${tag}] SKIP 产物不在场，跳过本次安装版验收。`);
  for (const l of lines) console.log(l);
  console.log(`[${tag}] 这不是失败：本节只验证「装上去的那份」。先 npm run build，再复查。`);
  console.log(`[${tag}] 若要强制要求产物，设 CHECK_INSTALL_REQUIRE=1。`);
  process.exit(SKIP_EXIT);
}

/** 打印一行机器可读的跳过标记，便于日志检索 */
export function skipMarker(tag, reason) {
  console.log(`SKIP ${tag} · ${reason}`);
}
