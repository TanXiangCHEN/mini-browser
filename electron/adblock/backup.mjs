/**
 * 去广告配置的版本备份（应用版本升级 / 回滚时的第二道保险）。
 *
 * 应用版本变化时，在写入任何新格式之前，把当前 adblock.json 原样存一份到
 * backups/。这样即使新版本的配置不兼容，也能用 npm run rollback:config 还原。
 * 规则文本本身另有 adblock-rules.prev.txt（设置面板「回退规则」），互不影响。
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve, sep } from "node:path";

export const SETTINGS_NAME = "adblock.json";
export const BACKUP_DIR_NAME = "backups";
const MAX_BACKUPS = 8;

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function writeJson(file, data) {
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
}

function prune(dir) {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  while (files.length > MAX_BACKUPS) {
    const old = files.shift();
    try {
      rmSync(join(dir, old), { force: true });
    } catch {
      /* 忽略 */
    }
  }
}

/** 版本未变化时不重复备份；返回 { created, file, from, to } */
export function backupOnVersionChange(dir, appVersion) {
  const settingsPath = join(dir, SETTINGS_NAME);
  if (!existsSync(settingsPath)) return { created: false, reason: "首次运行，尚无设置文件" };
  let data;
  try {
    data = readJson(settingsPath);
  } catch {
    return { created: false, reason: "设置文件损坏，跳过备份以免覆盖" };
  }
  const from = data.lastAppVersion || "unknown";
  if (data.lastAppVersion === appVersion) return { created: false, reason: "版本未变化" };

  const backups = join(dir, BACKUP_DIR_NAME);
  mkdirSync(backups, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const name = `${stamp}-v${from}.json`;
  writeJson(join(backups, name), data);
  data.lastAppVersion = appVersion;
  writeJson(settingsPath, data);
  prune(backups);
  return { created: true, file: name, from, to: appVersion };
}

export function listBackups(dir) {
  const backups = join(dir, BACKUP_DIR_NAME);
  if (!existsSync(backups)) return [];
  return readdirSync(backups)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const file = join(backups, f);
      let version = "unknown";
      try {
        version = readJson(file).lastAppVersion || "unknown";
      } catch {
        /* 忽略 */
      }
      const st = statSync(file);
      return { file: f, size: st.size, mtime: st.mtime.toISOString(), version, valid: true };
    })
    .sort((a, b) => b.file.localeCompare(a.file));
}

/** 校验目标必须位于 backups 目录内，且是合法的 adblock 设置结构 */
export function inspectBackup(dir, requested) {
  const backups = resolve(join(dir, BACKUP_DIR_NAME));
  const target = resolve(join(backups, basename(String(requested || ""))));
  if (!target.startsWith(backups + sep))
    throw new Error("路径越界：只允许恢复 backups 目录内的文件");
  if (!existsSync(target)) throw new Error(`备份不存在：${basename(target)}`);
  let data;
  try {
    data = readJson(target);
  } catch {
    throw new Error("备份文件不是合法 JSON，已拒绝恢复");
  }
  if (!data || typeof data !== "object" || typeof data.enabled !== "boolean") {
    throw new Error("备份结构不符合 adblock 设置格式，已拒绝恢复");
  }
  return { target, data };
}

/** 恢复前先把当前设置另存一份，保证恢复动作本身也可反悔 */
export function restoreBackup(dir, requested) {
  const { target, data } = inspectBackup(dir, requested);
  const settingsPath = join(dir, SETTINGS_NAME);
  const backups = join(dir, BACKUP_DIR_NAME);
  mkdirSync(backups, { recursive: true });
  let currentBackup = null;
  if (existsSync(settingsPath)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    currentBackup = `${stamp}-pre-restore.json`;
    writeJson(join(backups, currentBackup), readJson(settingsPath));
  }
  writeJson(settingsPath, data);
  prune(backups);
  return { restoredFrom: basename(target), currentBackup };
}
