/** 用项目自带 Electron 运行 eval/web-search/smoke-electron.mjs（Windows / POSIX 通用）。 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const electron = require("electron");
if (typeof electron !== "string") throw new Error("未能定位 Electron 可执行文件");

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE; // 否则 Electron 会退化成 Node，拿不到 net.fetch
const result = spawnSync(electron, [join(root, "eval", "web-search", "smoke-electron.mjs")], {
  cwd: root,
  env,
  stdio: "inherit",
  timeout: 120000,
});
if (result.error) throw result.error;
process.exit(result.status === null ? 1 : result.status);
