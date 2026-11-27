/**
 * 构建模式判定：NSIS 自用版 / Microsoft Store（MSIX）版双轨。
 *
 * 标记由构建脚本烘焙进 electron/version-meta.json 的 storeBuild 字段：
 *   - scripts/build.mjs（NSIS）写 false（缺省同样按 false 处理，兼容历史安装包）；
 *   - scripts/build-store.mjs（MSIX）临时写 true，打包后还原源码文件。
 * 运行时只读这份包内元数据，不依赖环境变量——用户启动应用时并不存在构建机的 env。
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const META_PATH = join(dirname(fileURLToPath(import.meta.url)), "version-meta.json");

/** 当前进程是否运行在商店（MSIX）构建里 */
export function isStoreBuild() {
  try {
    const meta = JSON.parse(readFileSync(META_PATH, "utf8"));
    return meta.storeBuild === true;
  } catch {
    return false;
  }
}
