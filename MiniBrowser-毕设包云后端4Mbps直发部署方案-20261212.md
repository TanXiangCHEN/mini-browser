# MiniBrowser 毕设包云后端 · 4Mbps 直发 150MB 部署方案

> 性质：**部署方案，尚未执行**。购机、域名、证书、部署、付费动作需你明确授权后才做。
> 日期：2026-12-12
> 对应规划：`MiniBrowser-毕设包多人运行规划-20261212.md`；对应代码：`cloud/server.mjs`、`cloud/cloud-lib.mjs`、`scripts/check-cloud.mjs`（`cloud:check` 19/19 PASS）。
> **云分工（用户 2026-12-12 确认）**：**阿里云毕设包按量机 = 迷你浏览器云后端**（更新分发 + 安装包 + 计数）；**腾讯云 49.233.78.159 = 足球数据库（FootyDB）**，保持现状、不参与本方案（其上 FootyDB 已按档位 A 停服务保数据，恢复命令见清理清单）。两者不混用。
> 带宽口径：本文按**出口带宽 4Mbps** 做设计（保守估计）。这个数字来自已查到的腾讯云包年机实测值；**阿里云毕设包按量机尚未购买、带宽未实测**，若实际高于/低于 4Mbps，按 §7 公式重算参数。

---

## 0. 结论先行

1. **4Mbps 直发 150MB 在技术上成立，但必须接受"单用户满速约 5.8 分钟"**。这不是瓶颈错误，是算术：4Mbps ≈ 500KB/s 理论上限，扣协议开销后有效约 450KB/s，150MB ÷ 450KB/s ≈ 350 秒。多人并发共用这 450KB/s，总时长按人数线性增加。
2. **服务端默认限速需在部署时显式调低**：默认全局令牌桶 `2MB/s`（=16Mbps）是 4Mbps 水管的 4 倍。**CLI 限速参数已于 2026-12-12 补齐（§3 已完成）**——`--bytes-per-second 450000 --max-per-ip 1` 可从 systemd 直接传入，`cloud:check` 21/21 全绿。部署时务必带这两个参数。
3. **必须挂 nginx 做 TLS 终止**，且 nginx 配置里有两条硬性要求：`proxy_buffering off`（否则 nginx 缓冲会绕过 node 的令牌桶，限速失效、水管被打满），`location /count { deny all; }`（否则反代后 node 看到的 remoteAddress 是 127.0.0.1，`/count` 的回环判定会对公网失效）。
4. **走域名 + DNS-01 Let's Encrypt + 8443**：域名只是证书载体，流量仍打阿里云 IP 的 8443 非标端口（不触发 80/443 未备案拦截），客户端零改动、隐私政策不用改。DNS-01 用阿里云 DNS（云解析 DNS）的 certbot 插件。
5. **运行仍是发版驱动**：平时释放阿里云按量实例不计费；发版开窗 24–48 小时，上传清单+安装包，用户自检升级，关窗后释放。这是唯一的"付费窗口"。
6. **流量红线**：毕设包 CDT 20GB/月免费 ≈ 131 次完整下载/月（按 150MB/次），6 个月约 800 次。发版开窗期必须开账单告警、只留当前版+上一版安装包。

---

## 1. 部署拓扑（阿里云侧）

```
NSIS 客户端 (update:check)
   │  https://<域名>:8443/latest.json              ← 计数 +1，返回清单
   │  https://<域名>:8443/installers/<name>.exe    ← 直发安装包
   ▼
[阿里云安全组] 只放行 8443（另留 22 供 SSH 运维）
   ▼
阿里云 ECS 按量实例（2核2G，国内地域，毕设包抵扣）
   ├── nginx (TLS 终止, listen 8443, proxy_buffering off, deny /count)
   │      │  127.0.0.1:8444 (仅本机)
   │      ▼
   └── node cloud/server.mjs --root /srv/mb-cloud --host 127.0.0.1 --port 8444
          --bytes-per-second 450000 --max-per-ip 1   ← §3 已补齐，直接用
          ▼
      /srv/mb-cloud/
         ├── latest.json          （发版时替换）
         └── installers/
             ├── MiniBrowser-0.1.<N>-nsis.exe   （当前版）
             └── MiniBrowser-0.1.<N-1>-nsis.exe （上一版，回退用）

【另一朵云，互不干涉】
腾讯云 49.233.78.159 → FootyDB（db/footydb.db 222M + footydb_log.db 29M）
   状态：档位 A 已停服务、禁用定时器，数据原样保留；80/443/18063(caddy/kickoff/Hermes) 仍在跑。
```

**为什么 node 不直接监听公网 8443**：一是它只支持 HTTP、没有 TLS；二是 `/count` 的回环判定依赖真实来源 IP。反代 + 本机监听两项一起解决，node 代码除限速参数外零改动。

---

## 2. 前置条件清单（部署前你需要准备/授权）

| 项 | 说明 | 状态 |
|---|---|---|
| 阿里云毕设包按量 ECS 2核2G | 最低可抵扣档，国内地域；按发版开窗开机 | ❌ 未购买，需你授权 |
| CDT / 流量包 | 阿里云按量实例开通 CDT 后国内每月 20GB 免费流量；开通永久生效不可关闭 | ❌ 未开，需你确认 |
| 便宜域名 | ¥10–60/年，A 记录解析到该 ECS 公网 IP（仅作证书载体） | ❌ 未购买 |
| Let's Encrypt 证书 | DNS-01 签发（用阿里云 DNS 插件，无需开 80 端口验证），自动续期 | ❌ 未签 |
| 安全组规则 | 阿里云 ECS 安全组放行 8443 + 22；8443 非标端口是否需工单报备——**未实测** | ❌ 未确认 |
| 安装包 | `release/MiniBrowser-0.1.<N>-nsis.exe`（约 150MB）+ 真实 sha256/size | ✅ 构建产物已有 |
| `cloud:check` | 19/19 PASS，已入 `verify:all:fast` | ✅ 已完成 |

> 腾讯云那台机**不动**：FootyDB 保持档位 A（停服务保数据），不上传迷你浏览器、不占用它的 443/8080；它 12-22 到期的事另算。

---

## 3. 部署前的 CLI 限速参数改动（✅ 2026-12-12 已完成）

> 状态：已实现并验证。`cloud/server.mjs` 的 `parseArgs()` 现支持 `--bytes-per-second` 与 `--max-per-ip`，CLI/systemd 可直接传入；`cloud:check` 21/21 PASS。下方为实现细节留档。

改动前 `parseArgs()` 只认 `--root/--host/--port`，限速参数只能靠 `createCloudServer({ bytesPerSecond, maxPerIp })` 模块调用传入，CLI/systemd 无法设置。默认 `2MB/s` 在 4Mbps 出口上是 4 倍超发。

**建议改动**：在 `parseArgs` 增加 `--bytes-per-second` 与 `--max-per-ip`，并把值透传给 `createCloudServer`：

```
else if (a === '--bytes-per-second' && argv[i + 1]) {
  const n = Number(argv[++i]);
  if (!Number.isFinite(n) || n <= 0) throw new Error('无效限速：' + n);
  out.bytesPerSecond = Math.floor(n);
}
else if (a === '--max-per-ip' && argv[i + 1]) {
  const n = Number(argv[++i]);
  if (!Number.isInteger(n) || n < 1) throw new Error('无效并发：' + n);
  out.maxPerIp = n;
}
```

**实际改动已完成（2026-12-12）**：
- `cloud/server.mjs`：`parseArgs()` 增加 `--bytes-per-second`（正数校验、取整）与 `--max-per-ip`（正整数校验）两个参数，透传给 `createCloudServer`；顶部用法注释同步更新。
- `scripts/check-cloud.mjs`：补 2 条 CLI 解析单测（合法值透传、非法值拒绝），门禁从 19 项增至 **21 项，21/21 PASS**。
- 验证：CLI 冒烟（合法参数正常启动监听、非法参数拒绝启动）、`cloud:check` 21/21、`verify:all:fast` 62/63（唯一失败项 `store:meta:check` 为既有截图缺失，与本次无关）。

---

## 4. 服务器初始化步骤（阿里云 ECS，按顺序，均未执行）

### 4.1 系统与目录

```
# Ubuntu 22.04 LTS，2核2G，40GiB 系统盘（按量，毕设包抵扣）
sudo apt update && sudo apt install -y nginx certbot python3-certbot-dns-aliyun nodejs
sudo mkdir -p /srv/mb-cloud/installers /opt/mb-cloud
node -v    # 需 >= 18（项目现有 Node 22 可用）
```

### 4.2 上传产物（从本机 scp 到阿里云 ECS）

```
scp release/latest.json <user>@<阿里云IP>:/srv/mb-cloud/latest.json
scp release/MiniBrowser-0.1.<N>-nsis.exe <user>@<阿里云IP>:/srv/mb-cloud/installers/
scp cloud/server.mjs cloud/cloud-lib.mjs <user>@<阿里云IP>:/opt/mb-cloud/
```

改 `latest.json` 的 `installerUrl` 为本机地址，**sha256 / size 保持构建产物真实值**（客户端 `applyUpdate()` 会重算校验，改错就升级失败）：

```
"installerUrl": "https://<域名>:8443/installers/MiniBrowser-0.1.<N>-nsis.exe"
```

### 4.3 systemd 服务（发版开窗时启动）

```
[Unit]
Description=MiniBrowser cloud backend (stateless)
After=network.target

[Service]
Type=simple
User=<运维用户>
WorkingDirectory=/srv/mb-cloud
ExecStart=/usr/bin/node /opt/mb-cloud/server.mjs \
  --root /srv/mb-cloud --host 127.0.0.1 --port 8444 \
  --bytes-per-second 450000 --max-per-ip 1
Restart=on-failure
RestartSec=3
StandardOutput=null
StandardError=journal

[Install]
WantedBy=multi-user.target
```

- **不要 `enable`**：发版驱动，平时实例释放；开窗时 `systemctl start mb-cloud`，关窗 `stop` 后在阿里云控制台释放实例。
- `StandardOutput=null` 是因为"零存储"口径下不应留应用输出；journal 仅异常时排障用，不含请求元数据（服务端 stdout 本来也只有启动/停止两行）。

### 4.4 nginx 反代（关键配置，逐条有原因）

```
server {
    listen 8443 ssl;
    server_name <域名>;
    ssl_certificate     /etc/letsencrypt/live/<域名>/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/<域名>/privkey.pem;

    location /count {
        deny all;                      # 必须：反代后 node 看到的是 127.0.0.1，
        return 403;                    # 不 deny 会让公网读到计数端点
    }

    location / {
        proxy_pass http://127.0.0.1:8444;
        proxy_buffering off;           # 必须：否则 nginx 缓冲绕过 node 令牌桶，
        proxy_request_buffering off;   #       限速失效、4Mbps 水管被打满
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        client_max_body_size 1m;       # 只有 GET，不需要大 body
    }
}
```

`/count` 的正确读法：SSH 进阿里云 ECS 本机读 `curl -s http://127.0.0.1:8444/count`，不经 nginx。

### 4.5 TLS 证书（阿里云 DNS-01）

```
# /etc/letsencrypt/aliyun.ini（权限 600，不进 git）
dns_aliyun_access_key = <阿里云 AccessKey ID>
dns_aliyun_access_key_secret = <AccessKey Secret>

certbot certonly --dns-aliyun --dns-aliyun-credentials /etc/letsencrypt/aliyun.ini \
  -d <域名> --non-interactive --agree-tos -m <邮箱>
```

- 用 **DNS-01 + 阿里云云解析 DNS**，不开 80 端口，不依赖未备案域名走标准端口。
- 续期：`certbot renew --deploy-hook "systemctl reload nginx"`，加 systemd timer。
- AccessKey 建议用 RAM 子账号、最小权限（仅该域名的 DNS 解析记录读写），凭据文件权限 600，不进日志。

### 4.6 客户端接线（零改码）

用户在设置里把更新源填成 `https://<域名>:8443/latest.json`，写入 `userData/update.json`。商店版 `checkUpdate()` 提前返回 `managedByStore`，不受影响、也不计数。

---

## 5. 4Mbps 带宽账与参数推荐

| 项 | 数值 | 依据 |
|---|---|---|
| 理论上限 | 4 Mbps ≈ 500 KB/s | 1 byte = 8 bits |
| 有效吞吐（扣 TCP/TLS 开销） | ≈ 450 KB/s | 经验值，需实测 |
| 推荐 `bytesPerSecond` | **450000**（约 439 KiB/s） | 留约 10% 余量给握手/小请求 |
| 推荐 `maxPerIp` | **1** | 防单 IP 多线程抢占共享令牌桶 |
| 单用户满速下载 150MB | **≈ 350 秒（5.8 分钟）** | 157,403,784 B ÷ 450,000 B/s |
| 2 用户并发 | 各 ≈ 11.6 分钟 | 令牌桶是**全局单例**，共享 450KB/s |
| 每月免费额度可下载 | **≈ 131 次**（20GB ÷ 150MB） | 6 个月约 800 次 |
| 一次发版 10 人各下载 1 次 | ≈ 1.5GB | 开窗 24–48h 内完成 |

**护栏（三条必做）**：
1. 阿里云费用中心设 **50% / 80% 账单告警**，发版期每日看出网流量。
2. `/installers/*` 只留当前版 + 上一版，旧版及时删。
3. 单 IP 限并发 1 + 全局限速 450KB/s，防单用户拖垮窗口。

> 诚实提醒：4Mbps 直发的体验代价是真实的——用户点升级后要等约 6 分钟。将来若改阿里云 OSS+CDN 外置安装包，只需改清单 `installerUrl` 一个字段，客户端零改动。

---

## 6. 发版开窗 SOP（每次发版照做）

1. **开机**：阿里云控制台创建/启动按量 ECS（2核2G，国内地域，毕设包抵扣）。
2. **配网**：确认公网 IP、安全组 8443+22 规则、域名 A 记录指向该 IP。
3. **部署**：按 §4 上传服务端、清单、安装包；起 nginx；`systemctl start mb-cloud`。
4. **签证书**（首次）：按 §4.5 用阿里云 DNS-01 签发。
5. **验证**：`curl https://<域名>:8443/latest.json` 返回清单；本机 `curl 127.0.0.1:8444/count` 涨 1；真机 `update:check` 读到远程版本；`update:apply` 下载后 sha256/size 校验通过。
6. **开窗**：告知试用者升级窗口 24–48h；每日看出网流量与账单告警。
7. **关窗**：确认无大量下载 → `systemctl stop mb-cloud` → 阿里云控制台**释放实例**（停止仍计费，必须释放才停费）。

---

## 7. 若实测带宽 ≠ 4Mbps：参数重算公式

```
bytesPerSecond ≈ 实测带宽(Mbps) × 1,000,000 ÷ 8 × 0.9
单用户下载秒数 = 安装包字节数(157,403,784) ÷ bytesPerSecond
```

| 实测带宽 | 推荐 bytesPerSecond | 单用户满速 |
|---|---|---|
| 2 Mbps | 225000 | ≈ 11.6 分钟 |
| 4 Mbps（本文基准） | 450000 | ≈ 5.8 分钟 |
| 5 Mbps | 562500 | ≈ 4.7 分钟 |

带宽不够又想提速：把安装包外置到阿里云 OSS+CDN，改 `installerUrl` 即可，客户端零改动。

---

## 8. 验收清单

| 检查项 | 口径 | 状态 |
|---|---|---|
| `cloud:check` | 19/19 PASS（纯函数 + 静态不变量 + 端到端） | ✅ 已完成（本地） |
| `verify:all:fast` | cloud:check 在 fast 清单通过；`store:meta:check` 缺截图是 W10 遗留、与云后端无关 | ⚠️ 62/63 |
| 远程清单读取 | `curl https://<域名>:8443/latest.json` 返回合法清单 | ❌ 未部署 |
| 计数 | 本机 `/count` +1；公网 `/count` 403 | ❌ 未部署 |
| 真机升级 | `update:check` 见新版本 → `update:apply` 下载 sha256+size 校验通过 | ❌ 未部署 |
| 限速 | 实测下载速率 ≈ 450KB/s，未打满水管 | ❌ 未部署 |
| 账单 | 50%/80% 告警生效；开窗期出网流量符合预期 | ❌ 未部署 |
| 双云隔离 | 腾讯云 FootyDB 未受部署影响（仍停机保数据） | ❌ 待部署后复核 |

---

## 9. 回滚

- **客户端**：设置里把更新源改回本地/原地址；`userData/update.json` 改回。
- **服务端**：阿里云 ECS 释放实例即全部消失（无状态、无数据要迁）。
- **腾讯云**：本方案从未触碰；FootyDB 若要恢复，按清理清单的 `systemctl enable --now footydb.service` + 5 个 timer 恢复，与本方案无关。

---

## 10. 诚实声明

- **未实测**：阿里云毕设包机型抵扣资格、按量实例实际出口带宽、8443 非标端口安全组/工单策略、阿里云 DNS-01 签证书顺畅度、CDT 流量阶梯单价，均基于源码与公开规则推演。4Mbps 这个数来自腾讯云包年机实测，**阿里云机实际值未知**，部署第一步应先测速。
- **"不存任何信息"的边界**：A 口径服务端只持有一个内存整数，不记 IP/UA/时间戳、不落盘、重启归零。nginx 的 `deny /count` + node 回环判定是两道锁；TLS 终止在 nginx、证书私钥在阿里云 ECS 本机，均不涉及用户数据持久化。
- **指标不是人数**：只数请求次数，不去重、不覆盖商店版、不覆盖未配置远程源的安装。
- **本轮未改产品代码、未采购、未部署、未提交、未推送**；腾讯云那台机本轮也没动。

---

## 11. 需要你授权/确认才能继续

1. ~~是否批准 §3 的 CLI 参数改动~~ —— **✅ 2026-12-12 已完成并验证**（21/21 PASS），无需再授权。
2. **是否现在开始采购**：阿里云按量 ECS 2核2G + CDT + 域名（涉及付费，需你明确授权）。
3. **DNS 凭据**：阿里云 DNS-01 用的 AccessKey，是否用 RAM 子账号最小权限、凭据如何安全提供。
4. **8443 入站策略**：是否先向阿里云工单确认非标端口是否需报备。
5. **是否接受单用户约 5.8 分钟的升级等待**；若不接受，改阿里云 OSS+CDN 外置（改 installerUrl 一个字段）。
