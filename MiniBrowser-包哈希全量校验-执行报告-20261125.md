# 包 ↔ 源码全量一致性校验 · 执行报告（2026-11-25）

> 对应《MiniBrowser 再优化规划（2026-11-25）》的 **①  P0-A**。
> 性质：**已实现并实测**。本文只记录代码改动、判定语义与可复现的验证命令。
> 基线口径不变：`源码存在 ≠ 历史通过 ≠ 本轮通过 ≠ 已打包 ≠ 已安装验证`。

---

## 1. 一句话结论

把「包 = 源码」的证据强度从 **7 个固定文件** 扩到 **全量 70 个文件**，
并让**打包时刻**成为唯一的硬拦截点：不一致直接让构建失败，而不是产出一个"看起来很新"的包。
四类偏差（源码已改 / 源码已删 / 包内缺失 / 包内多出）**全部指名到文件**。

真实打包 0.1.49 的输出就是证据：

```text
[build] 包清单 70 个文件：70/70 全部与源码一致
```

---

## 2. 为什么这件事必须做（真实事故）

0.1.47 的包与源码**不一致**——5 个文件 DIFF：

| 文件 | 源码 | 0.1.47 包内 |
|---|---|---|
| `electron/desktop/explorer.mjs` | `0c6c69b324` | `c894e7526e` |
| `electron/grabber/stream.mjs` | `bb83e8d287` | `a2ac3db1f4` |
| `electron/roundtable/hub.mjs` | `4a07983b1f` | `5614de13d7` |
| `electron/roundtable/engine.mjs` | `afcb1cc737` | `275a2e2363` |
| `electron/roundtable/mcp-server.mjs` | `dd86f03139` | `54c55827a4` |

而当时 `npm run security:check` 报的是：

```text
[PASS] 包内文件哈希 · 7/7 全部与源码一致
```

**这条 PASS 是真的**（它抽查的那 7 个文件确实没改），但它给出的「包与源码一致」印象**超出了实际覆盖范围**。
5 个 DIFF 全在盲区，靠人工逐一哈希比对才发现。

这是**会重复发生**的一类问题：每次格式化、每次小改不重打包，都会复制同一种"门禁绿、包是旧的"状态。

---

## 3. 改了什么

| 文件 | 改动 |
|---|---|
| `scripts/package-hash-lib.mjs` | **新增**。白名单解析 + 源码侧应打包集合推导 + 全量清单生成 + 三方核对 + 一行人话摘要 |
| `scripts/build.mjs` | 打包末尾**生成** `release/package-manifest.json` 并**立即核对**；不一致 `throw`，构建失败。清单条目增加 `packageFiles` 指纹 |
| `scripts/check-security.mjs` | 删掉写死的 7 文件 `keys[]` 与死函数 `sha16`；改读清单全量比对；新增 `--package-strict` |
| `package.json` | 新增脚本 `package:hash`（= `check-security.mjs --package-strict`） |
| `README.md` | 补「包 ↔ 源码一致性（全量）」小节：命令、判定语义、历史教训 |
| `test/packageHashContract.test.ts` | **新增 16 条用例**，锁定解析、四类偏差、语义校验与门禁接线 |

### 3.1 白名单解析（这里踩到一个真实 bug）

`electron-builder.yml` 的排除项带行尾注释：

```yaml
- '!electron/adblock/content-preload.cjs' # 死文件：去广告 CSS 早已并入 grabber/content-preload.cjs
- '!electron/reputation/seeds.json'       # 构建期明文种子：仅用于生成 blocklist.json，运行时不进包
```

初版实现只做 `replace(/^["']|["']$/g, '')`，结果把 `# 死文件…` 整段当成路径值，
**两条排除规则直接失效**，反过来把本该排除的文件报成「漏打」。

修正为 `cleanYamlScalar()`：引号开头 → 取到配对收尾引号；否则截断到第一个「空白 + #」。
现在正确解析出 **6 条包含 + 8 条排除**，推导出的应打包集合与真实产物**精确一致**（70 vs 70，无缺无多）。

### 3.2 `package.json` 为什么不比字节

`electron-builder` 会：注入版本号（`0.0.1 → 0.1.49`）、裁掉 `devDependencies`。
逐字节比对必然永远 DIFF，那种"必然误报"的检查等于没有检查。

因此对 `package.json` 走**语义校验**：比 `main` 与 `type`，并记录实际版本。
**不是无条件放行**——`main` 字段不一致仍会报错（有专门用例守住）。

---

## 4. 判定语义（这是本次最重要的设计取舍）

| 场景 | 判定 | 理由 |
|---|---|---|
| 打包流程 `build.mjs` | **不一致即构建失败** | 唯一能确定「产物刚生成、源码就是这一版」的时刻 |
| `security:check` 默认 | **WARN**，逐文件指名 | 日常改一行源码未重打包是**常态**；默认 FAIL 会让 `verify:all:fast` 天天红，人就开始忽略门禁 |
| `npm run package:hash` | **FAIL** | 发版 / 验收前的显式核对 |

**为什么不默认 FAIL**：`security:check` 在 `verify:all:fast` 里。
若默认阻断，developer 每改一行都要先花几分钟重打包才能让日常门禁转绿——
这正是本项目已经付过代价的那类问题（`stream:check` 曾间歇假失败、失败时一行输出都没有，导致门禁可信度受损）。
**让门禁常态报红，等于让门禁失效**。所以把硬拦截放在打包那一刻，日常只做提醒。

---

## 5. 验收证据（全部为实测输出）

### 5.1 正向：真实打包 0.1.49

```text
[build] 包清单 70 个文件：70/70 全部与源码一致
[build] 产物：release/MiniBrowser-0.1.49-20261125055617-nsis.exe
[build] 大小：116.3 MB
[build] sha256：0c014f8795f4fa7a083730fd8211231a9d76100b69aa92456c2e77d3d3243820
```

`release/package-manifest.json`：

```json
{ "version": "0.1.49", "buildSeq": 49, "fileCount": 70,
  "configDrift": { "expectedCount": 70, "actualCount": 70, "missing": [], "extra": [] } }
```

`release/manifest.json` 对应条目新增 `packageFiles: 70`，可随时追溯"这版包里有几个文件"。

### 5.2 负例：四类偏差逐一命中

| # | 人为制造 | 实际输出 | 退出码 |
|---|---|---|---|
| 1 | 改 `electron/agent/hud.mjs` 不重打包 | `69/70 一致 · 源码已变更 1：electron/agent/hud.mjs` | `--package-strict` → **1** |
| 2 | 从包内删除 `electron/agent/hud.mjs` | `包内缺失 1：electron/agent/hud.mjs` | **1** |
| 3 | 包内塞入 `electron/stray-probe.txt` | `包内多出 1：electron/stray-probe.txt` | **1** |
| 4 | 恢复全部改动 | `70/70 全部与源码一致` | **0** |

第 1 条是关键：**指名到文件**，而不是只报"有 1 个文件不一致"。
只报个数等于没报——使用者仍要去手动 diff 才能知道是哪个文件。

### 5.3 回归

```text
npm run verify:all:fast   →  39/39 通过（含 security:check 与 build:check）
npm run lint              →  0 errors
npm run format:check      →  All matched files use Prettier code style
npm run typecheck         →  pass
npx vitest run test/packageHashContract.test.ts  →  16 passed
```

---

## 6. 日常怎么用

```bash
# 平时：只提示，不阻断（日常改动未重打包属常态）
npm run security:check

# 发版 / 答辩前核对：不一致即失败
npm run package:hash

# 打包时自动生成清单并硬核对，无需手动介入
npm run build
```

---

## 7. 边界与未做

1. **只校验源码 ↔ 包内文件**。运行期行为（模块能否加载、SQLite 是否可用）由 `installed:*` 负责，本次未改动。
2. **清单不含安装包内的 Electron 运行时与 NSIS 生成物**（`resources/app` 之外的 360 MB），那部分由 `manifest.json` 的 exe sha256 覆盖。
3. **`release/` 已在 `.gitignore` 中**，清单是构建产物，不入库；重打包即重建，因此不需要版本管理。
4. **本次未在第二台机器验证**；`build.mjs` 的阻断分支只在"人为漂移"场景下命中过，未遇到自然发生的漏打。
5. 规划中 ① 之外的五条（CI 覆盖、拆 `main.mjs`、启动预算、产品面两项、发布卫生）**均未开始**。

---

## 8. 与规划文档的对应关系

《MiniBrowser 再优化规划-20261125.md》§4 P0-A 已标记 ✅，并在 §6 执行顺序中标注完成。
后续建议起点是 **② P0-B（CI 纳入 fast 门禁）**——它的 B1 步（`installed:*` 缺产物时 SKIP 而非 FAIL）与本次改动无冲突。
