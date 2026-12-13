# MiniBrowser 毕设包云后端 · 实施说明（阶段 0 + 阶段 1 已实现）

> 日期：2026-12-12
> 对应规划：`MiniBrowser-毕设包多人运行规划-20261212.md`（A 纯计数 + 发版驱动 + 安装包直发 + 国内 IP:8443）
> 状态：**代码已完成并通过门禁**；未采购、未部署、未改隐私政策、未碰真实服务器。

---

## 0. 交付了什么

| 文件 | 作用 |
|---|---|
| `cloud/cloud-lib.mjs` | 零依赖纯逻辑：A 纯计数、回环判定、路径穿越防护、清单校验、内存限流 |
| `cloud/server.mjs` | 无状态 HTTP 服务：静态发 `latest.json`（计数 +1）+ 直发安装包（限速/限并发）+ 仅回环 `/count` |
| `scripts/check-cloud.mjs` | `cloud:check` 门禁：纯函数单测 + 静态源码不变量 + 临时端口端到端 |
| `package.json` | 新增 `cloud:check` 脚本 |
| `scripts/verify-all.mjs` | fast 门禁加入 `cloud:check` |

**未改**：Electron 主进程（避开行数棘轮）、隐私政策、任何截图/商店元数据、任何真实服务器配置。

---

## 1. 服务端接口（就三个）

| 方法 | 路径 | 行为 | 计数 |
|---|---|---|---|
| GET | `/latest.json` | 静态返回清单 | **+1**（唯一计数点） |
| GET | `/installers/<name>` | 直发安装包，单 IP 限并发 + 字节限速 | 不计 |
| GET | `/count` | 返回 `{"count":N}` | **仅回环可读**（非本机 403） |

其它请求一律 404。没有访问日志、没有落盘、没有 IP/UA/时间戳写入，进程重启计数归零。

### 运行方式

```
# 静态目录需含 latest.json 与 installers/ 子目录
# 4Mbps 水管的部署必须显式带限速两参数（默认 2MB/s 会超发 4 倍）
node cloud/server.mjs --root <目录> --host 0.0.0.0 --port 8443 \
  --bytes-per-second 450000 --max-per-ip 1
```

CLI 参数（2026-12-12 补齐，可从 systemd 直接传入）：
- `--bytes-per-second <正数>`：全局令牌桶速率，字节/秒；默认 `2097152`（2MB/s）；4Mbps 水管建议 `450000`。
- `--max-per-ip <正整数>`：单 IP 同时下载数；默认 `2`；小水管建议 `1`。
- 非法值（≤0 / 非数字 / 非整数并发）启动即抛错拒绝。

上线时把 `--host` 设为 `0.0.0.0`、前面挂 nginx 做 TLS 终止（规划 §4 的域名 + DNS-01 Let's Encrypt + nginx 8443，另需 `proxy_buffering off` 与 `deny /count`），防火墙只放行 8443。

### 安全护栏（对应规划 §2.3 / §4）

- **路径穿越**：`/installers/` 只接受 `^[A-Za-z0-9][A-Za-z0-9._-]{0,180}\.(exe|msi)$`，拒绝 `..`、斜杠、控制字符。
- **单 IP 限并发**：默认每 IP 同时最多 2 个下载，超出返回 429。
- **字节限速**：默认 2MB/s 令牌桶，防止 150MB 安装包吃满 4Mbps 小水管（这台毕设包按量机的现实约束）。
- **清单校验**：`validateManifest` 要求 app/buildSeq/version/sha256/size + installerUrl 或 installerFile；`installerUrl` 必须 http(s) 且指向 `/installers/`。

> 注：规划按阿里云毕设包按量机（2核2G）写；本机现有腾讯云 49.233.78.159 是**包年包月 + 4Mbps + 多服务共用**，不适合当这台云后端（已单独出清理清单）。两者不要混。

---

## 2. 门禁验证结果

**`node scripts/check-cloud.mjs`：19/19 PASS**

- 纯函数 10 项：计数零参数/累加/归零、回环判定、路径穿越、installerUrl、清单校验、限并发、限速、CLI 端口越界、CLI 限速/并发合法值透传、CLI 限速/并发非法值拒绝。
- 静态源码 6 项：bump 零参数、无 per-request 日志、无写盘 API（剥离注释后扫描）、`/count` 回环校验、限流接线、门禁接线。
- 端到端 5 项：真实临时端口下计数累加 3 次、`/count` 仅含 count 字段、路径穿越被拒、安装包字节/sha256 一致、并发超限 429。

**`npm run verify:all:fast`：62/63 PASS**

- `cloud:check` 已作为 fast 项跑到并通过（日志 `[PASS] 毕设包云后端 … cloud:check`）。
- 唯一失败 `store:meta:check`：缺截图 `.screenshots/p3-hero-1366x768-veil.png`，**是 W10 提交准备遗留项，与本次云后端改动无关**（本次未碰截图/商店元数据）。需你决定是否补图，我未擅自处理。

---

## 3. 还没做 / 需你确认

1. **购机与部署**：毕设包按量实例尚未购买，`--root` 目录内容需你上传（发版时把 `latest.json` + 安装包放上去）。购机/部署/付费动作按约定需你明确授权。
2. **TLS 证书**：按规划走"域名 DNS 解析到该 IP + DNS-01 Let's Encrypt + 8443"，尚未执行。
3. **安装包直发 vs 外置**：本机 4Mbps 实测未做；若毕设包按量机带宽同样是 2–5Mbps，150MB 单用户满速约 5 分钟。是否接受，或改安装包外置（对象存储），待你定。
4. **W10 截图缺失**：`store:meta:check` 因此红灯，属提交准备范畴，未擅自补。

---

## 4. 诚实声明

- 服务端代码是**新写的独立模块**，零 npm 依赖，只用 node 内置模块；未在真实公网环境部署验证。
- 端到端测试用系统临时端口 + 假安装包，验证的是逻辑正确性，不等于公网 TLS / 真实带宽下的表现。
- 全程未对任何真实服务器做写操作；腾讯云那台的 FootyDB 停服是上一轮已授权的操作，与本模块无关。
- 本轮未提交、未推送。

---

## 5. 部署后补测（2026-12-12 晚）

上文 §1–§4 记录的是**部署前**状态。以下为阿里云 ECS 实际部署完成后的补测结果：

### 5.1 客户端远程更新链路（原「未实测」，现真机通过）

原规划中 `update-center.mjs` 远程 http 路径一直标记「未实测」。现用隔离 userData（清空态）的 Electron 真机探针，调用**真实** `checkUpdate` 逻辑验证：

- 命令：`npm run cloud:client-check`（独立门禁，依赖公网服务器，**不进** `verify:all:fast` 以保证后者可离线运行）
- 探针：`scripts/cloud-client-check.mjs` + `scripts/cloud-client-check-child.mjs`
- 证据：`release/cloud-client-evidence.json`
- 结果：**8/8 ALL PASS** — 源设置生效、远程清单读取成功（error=null）、识别为远程清单（manifestPath 空）、字段完整（buildSeq/version/sha256/size）、installerUrl 正确指向阿里云 8443、非商店版、同版本不误报更新、新版本（buildSeq=999）能正确判定 `updateAvailable=true`。
- 安全：探针只调用 `update:check` / `update:source-set` / `update:source-get`，**不调用** `update:apply`（会静默安装 exe）。

### 5.2 仍待确认（未变）

- **TLS 证书**：当前为 HTTP 起步（`http://101.201.211.182:8443`），域名 + DNS-01 Let's Encrypt 未执行。
- **安装包直发带宽**：150MB 在本机已验证完整字节直发（200 + content-length 正确），但单用户满速耗时未做长下载实测。
- **W10 截图缺失**：`store:meta:check` 红灯仍在，属提交准备范畴。
