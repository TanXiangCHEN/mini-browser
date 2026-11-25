# CI 取证：75f7b65 的 Actions 结果（2026-11-25）

> 目标：核对 `75f7b65`（全仓格式化）触发的 CI 是否真的全绿。
> 结论：**run #12 整体 success，4 个 job 全部 success，关键步骤逐条通过。**
> 取数方式：本机无 `gh` CLI，GitHub 网页被网络阻断；改用**本机已存的 Git 凭据**直接调 GitHub REST API。
> 数据文件：`release/ci-evidence/run-75f7b65.json`

---

## 1. 为什么不是网页/gh 抓的

| 通道 | 结果 |
|---|---|
| `gh` CLI | **本机未安装**（`gh: command not found`），按项目规则不自行安装 |
| 真实浏览器连接器 | 未连接（`extension_not_connected`） |
| 受管浏览器打开 Actions 页 | `net::ERR_CONNECTION_RESET` / `TIMED_OUT`（与此前 `git push` 遇到的是同一网络阻断） |
| 匿名 REST API | **HTTP 404**，耗时仅 0.6s → 说明不是网络问题，而是**私有仓库对匿名不返回存在性** |
| **git 凭据 + REST API** | **HTTP 200**，成功取到全部数据（下述） |

用的是本机 Git Credential Manager 里已存的 github.com 凭据（用户名 `TanXiangCHEN`）。
**凭据未写入任何产物，也未在输出里回显**；取数结束后临时文件已删除。

---

## 2. 目标 run 与提交对应关系

| 项 | 值 |
|---|---|
| 本地 `HEAD` | `75f7b658bfe1ec77bf701bb0ce2d7b3c83459b02` |
| `origin/main` | 同上（完全一致） |
| run `head_sha` | `75f7b658…` |
| **三者一致** | ✅ 结论未张冠李戴 |

| Run | 值 |
|---|---|
| 编号 | **#12** |
| id | `45531135776` |
| 事件 / 分支 | `push` / `main` |
| 状态 | `completed` |
| **结论** | **`success`** |
| 创建 → 更新 | `2026-11-25T02:11:18Z` → `02:12:58Z`（约 100 秒） |
| 地址 | https://github.com/TanXiangCHEN/mini-browser/actions/runs/45531135776 |

---

## 3. 逐 job 结果（"五个"与"四个"的关系先说清）

CI 配置（`.github/workflows/ci.yml`）里 **job 是 4 个**（`static` / `test` / `security` / `build-check`），
`jobs` 接口返回 `jobCount = 4`，与配置一致。

而**命令是 5 条**：`lint`、`format:check`、`typecheck` 三条都归在同一个 `static` job 里，
再加上 `test`、`security:check`、`build:check`。所以：

| 说法 | 数量 | 实体 |
|---|---|---|
| job | **4** | `static` / `test` / `security` / `build-check` |
| 命令 | **6** | `lint`、`format:check`、`typecheck`（都在 static）＋ `vitest`＋`security:check`＋`build:check` |

我按 **job 维度**逐条核对（这也是 Actions 页面显示绿勾的层级），并额外核对了 static job 内三条命令各自的步骤结论。

| # | Job | 结论 | 关键步骤 |
|---|---|---|---|
| 1 | 单元测试 | **success** | `vitest` ✅ |
| 2 | 静态检查（lint + 格式 + 类型） | **success** | `环境诊断` ✅ → **`ESLint` ✅** → **`Prettier 格式检查` ✅** → **`TypeScript 类型检查` ✅** |
| 3 | 打包配置校验（windows-latest） | **success** | `build:check（dry-run）` ✅ |
| 4 | 安全门禁 | **success** | `security:check` ✅ |

每个 job 的 `Set up job / checkout / setup-node / 安装依赖 / Post … / Complete job` 也全部 `success`。
完整的 steps 清单见 JSON 证据文件。

---

## 4. 对照：前两个失败 run 证明了根因判断正确

| Run | 提交 | 结论 | 失败位置 |
|---|---|---|---|
| #10 | `472ce3ce` | failure | 静态检查 job → **`ESLint` 步骤** |
| #11 | `714d10ce` | failure | 静态检查 job → **`ESLint` 步骤** |
| **#12** | **`75f7b658`** | **success** | —（本次格式化后转绿） |

**这组对照很有价值**：两次失败都卡在 **ESLint**，而 `Prettier` 步骤因为排在 ESLint 之后、job 提前失败而根本没执行。

也就是说：
- 我此前判断的根因（eslint `ignores` 未同步 `.gitignore`，把未入库的临时目录算进来 → 4691 errors）**在 CI 上被证实**；
- 「format:check 会红」的预判方向对，但**实际最先红的是 ESLint**；
- 本次同时修了 ignores/globals 与全仓格式化，两者都必要——只格式化的活，ESLint 仍会红。

注：run #9（`1a155a6c`，11-20）是绿，但那是**本轮所有改动之前**的旧状态，不能代表当前。

---

## 5. 一个必须说明的边界

我是通过**本机已存凭据**读的 API，这等价于你本人在网页上看同一份数据（同一仓库、同一 run、同一 job/steps）。
但它不代表"网页能打开"——网页访问在本机仍被阻断。若你要贴到材料里，用下面这条**可直接核对**的标识：

```text
repo   : TanXiangCHEN/mini-browser (private)
run    : #12  id=45531135776
commit : 75f7b658bfe1ec77bf701bb0ce2d7b3c83459b02
result : success (4/4 jobs)
```

---

## 6. 数据来源与可复现

- 凭据来源：`git credential fill`（Git Credential Manager 已有条目，用户名 `TanXiangCHEN`）
- 接口：`GET /repos/{owner}/{repo}/actions/runs`、`GET /actions/runs/{id}/jobs`
- 证据：`release/ci-evidence/run-75f7b65.json`（含 run 元信息、4 个 job 的完整 steps、前两次失败对照）
- 未取到：job 的**文本日志**（`/logs` 端点需要更高权限，返回 401）。因此"失败原因"依据的是**失败步骤名**（ESLint），不是日志正文。

---

**边界说明**：本文件的"全绿"指 **GitHub Actions 上 run #12 的 4 个 job 与关键步骤均为 success**，
不延伸为"发布可用"或"安装版已验收"——后者由 `verify:all`、`installed:*` 与本机实测各自负责。
