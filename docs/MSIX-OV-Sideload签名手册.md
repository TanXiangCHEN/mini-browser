# MSIX 本地 OV 签名 sideload 操作手册（2026-12-03）

> 适用路线：用户已选 **不上架 sideload + NSIS/MSIX 双轨保留**。
> 前置事实：本机**没有任何 OV 代码签名证书**，只有自签名证书（仅内测、外部 Windows 不信任）。
> OV 证书必须由用户本人向公共 CA 购买并完成实名/域名或邮件验证，**助手不代购、不伪造**。
> 本手册把"证书到位后"的每一步写死，拿到证书即可照做，不必再摸索。

---

## 0. 为什么必须 OV（而不是自签名或商店重签）

| 路线 | 签名者 | 外部用户安装 | 适用 |
|---|---|---|---|
| Microsoft Store 上架 | 微软重签 | 商店信任 | **不需要**自己买 OV（见 `MSIX-W1` 文档） |
| 本地自签名 | 自签证书 | 需手动装根证书，SmartScreen 仍警告 | 仅本机/内测 |
| **本地 OV sideload** | 你的 OV 证书 | 验证发布者身份，去掉"未知发布者" | **本手册路线** |

> 注意：OV 能证明"这是谁发布的"，但**首次 sideload 仍可能触发 SmartScreen**（信誉需累积）；
> 只有 EV 或大量下载量才能较快建立 SmartScreen 信誉。若你的目标是彻底消除 SmartScreen，
> 应改走商店上架（微软重签）。这一点在选 OV 前需清楚。

---

## 1. 你需要提供的东西（三选一）

1. **OV 证书已装入本机**：给我证书指纹（40 位十六进制，或证书 Subject），我用 `-Thumbprint` 签名；
2. **OV 证书的 .pfx 文件 + 密码**：放到本机任意路径，告诉我路径与密码（或设环境变量 `MB_SIGN_PFX_PASSWORD`），脚本临时导入后签名；
3. **硬件令牌 / KSP 证书**（如 CA 提供的 USB Key）：插入设备，给我指纹，脚本通过 KSP 调用私钥（私钥不可导出也没关系）。

> 密码/私钥只在本机使用，不写入仓库、不写进任何文档或日志。

---

## 2. 关键坑：MSIX 的 Publisher 必须与证书 Subject 逐字匹配

`electron-builder.store.yml` 当前 publisher 是打样用的值：

```yaml
publisher: 'CN=Mini Browser Local Signing (Internal Testing)'
```

**必须改成你 OV 证书的 Subject**（形如 `CN=Your Name, O=Your Org, C=CN`）。否则即便签名成功，
Windows 也会因 manifest Publisher 与签名者不一致而**拒绝安装**。

流程顺序不能颠倒：

1. 先拿到证书 Subject → 改 `electron-builder.store.yml` 的 `appx.publisher`；
2. **重新打包**（publisher 在打包时就烘进 manifest，改配置后必须重打，不能只重签旧包）；
3. 再签名。

`sign-appx.ps1` 已内置 Publisher 一致性预检：签名前会读 appx manifest 的 Publisher 与证书 Subject 比对，
不一致会直接报错并提示改配置重打包，避免签出装不上的包。

---

## 3. 完整执行步骤（证书到位后）

```powershell
# 0) 先看证书 Subject（用于填 publisher）——给 pfx 时
powershell -ExecutionPolicy Bypass -File .\scripts\sign-appx.ps1 -PfxPath ~\ov.pfx -PfxPassword "<pwd>" -SkipPublisherCheck -SkipMetaUpdate
#    输出里的 Signer= 就是 Subject；或单独看证书库：
#    Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.HasPrivateKey } | Select Subject,Thumbprint,NotAfter

# 1) 改 publisher：把上面得到的 Subject 原样填进 electron-builder.store.yml 的 appx.publisher

# 2) 重新打 MSIX 包（buildSeq 会递增，例如 0.1.121）
npm run build:store

# 3) 用 OV 签名（推荐带时间戳，证书到期后历史签名仍有效）
#    3a) pfx 直接签：
powershell -ExecutionPolicy Bypass -File .\scripts\sign-appx.ps1 -PfxPath ~\ov.pfx -PfxPassword "<pwd>" -TimestampServer http://timestamp.digicert.com
#    3b) 或证书已在库，按指纹签：
powershell -ExecutionPolicy Bypass -File .\scripts\sign-appx.ps1 -Thumbprint <OV指纹> -TimestampServer http://timestamp.digicert.com

# 4) 验收（应 16 PASS / 0 FAIL，含"已产出 appx 且哈希与元数据一致"）
npm run msix:check:built

# 5) 核对 release/store-build.json：signed=true、signer=OV Subject、issuer=CA、sha256 为签名后哈希
```

---

## 4. 脚本能力（`scripts/sign-appx.ps1`）

- `-Thumbprint`：从 `CurrentUser\My`（默认）或 `-StoreLocation LocalMachine` 取证书；硬件令牌 KSP 证书同样适用；
- `-PfxPath` + `-PfxPassword`（或环境变量 `MB_SIGN_PFX_PASSWORD`）：临时从 pfx 导入后签名；
- `-TimestampServer`：加 RFC3161 时间戳；OV 强烈建议加；
- `-SkipPublisherCheck`：仅用于第 0 步探查 Subject；正式签名不要加；
- 内置校验：私钥存在、在有效期内、含代码签名 EKU（1.3.6.1.5.5.7.3.3）；
- 签名后回写 `release/store-build.json` 的 `signed/signedAt/signer/issuer/timestampServer/sha256/size`。

---

## 5. 当前状态（2026-12-03）

| 项 | 值 |
|---|---|
| MSIX 打包链路 | 已验证：`npm run build:store` 产出 **0.1.121**，195.3 MB，`msix:check` 15/15 PASS |
| 当前产物 | `release/store/0.1.121/MiniBrowser-0.1.121-Store.appx`，signed=true，sha256 `6bfeb5ee...ca08d`，大小 204,698,900 B；`Get-AuthenticodeSignature=Valid`，Publisher 预检 OK |
| 签名门禁 | `npm run msix:check:built` **16 PASS / 0 FAIL**（哈希与元数据一致 + 已签名） |
| 旧包 | 0.1.120 未签名且哈希与元数据漂移，已被 0.1.121 取代，不作为交付物 |
| 签名口径标注 | **自签内测，不是 OV sideload**。`store-build.json` 已标 `signingKind=self-signed-internal-testing`、`externalTrust=false`、`internalTestingOnly=true`；外部 Windows 会告警，不可作为正式交付或真人验收证据 |
| 版号策略 | 用户确认：MSIX 走 0.1.121；NSIS 主交付已推进至 **0.1.126**（见 0.1.126 安装验证报告）。`build-store.mjs` 已从 `store-build.json` 独立取递增下界，实测不触碰 NSIS 的 buildSeq/latest |
| OV 证书 | **仍缺**（正式 sideload 硬阻塞）；OV 到位后须改 publisher → 重新打包（新版本）→ 重新签名 |
| NSIS 主交付 | **0.1.126**，包 sha256 `ee47ba3b…6507fe` 回读一致；已静默安装并完成阶段 6 真机验收，双轨互不污染 |

---

## 6. 用户改选：Microsoft Store（MSIX）上架路线

> 用户 12-03 16:11 明确选择 **Microsoft Store（MSIX）**。上面的 OV sideload 流程保留作备用，但不再是主线。
> 商店路线的关键事实（微软官方）：**MSIX/AppX 提交不要求自有 CA 证书，不需要 OV/EV/USB Token/pfx**；微软认证通过后由商店用 Microsoft 证书自动重签，用户安装无 SmartScreen 下载警告。本地开发证书只用于本机安装测试，不能拿去对外分发。

### 6.1 当前包离上架还差的东西

当前 `0.1.121` 包的清单身份是打样值，**不能直接提交**：

| 清单字段 | 当前值（打样） | 提交前必须改成 |
|---|---|---|
| `Identity/Name` | `com.workbuddy.minibrowser.store` | Partner Center 应用「产品标识」页给出的 **Package name** |
| `Identity/Publisher` | `CN=Mini Browser Local Signing (Internal Testing)` | Partner Center 给出的 **Publisher**（X.509 Subject 字符串，逐字一致、区分大小写） |
| `Properties/PublisherDisplayName` | `Mini Browser` | Partner Center 的 **Publisher display name** |
| `DisplayName` | `Mini Browser` | 必须与在 Partner Center 保留的应用名称一致 |
| `Version` | `0.1.121.0` | 四段式、第四段为 0；更新版必须比已发布包高 |

> 这些值在 Partner Center → 应用概述 →「产品管理 / 查看应用标识详细信息」里查看，必须逐字抄写后改 `electron-builder.store.yml` 的 `appx.identityName` / `appx.publisher` / `appx.publisherDisplayName` / `appx.displayName`，再重新 `npm run build:store`（新版本，不能只改 manifest）。

### 6.2 提交前清单（按微软 readiness checklist 收敛到本项目）

1. **账号**：注册并验证 Partner Center 开发者账号；在 Partner Center **保留应用名称**。
2. **身份**：抄回上表四个值；改配置 → 重新打包 → 核对包内 `AppxManifest.xml` 与网页逐字一致。
3. **隐私策略 URL**：Win32/Desktop Bridge 打包应用**无论是否收集个人信息都必须提供**；先准备一个可公开访问的 URL（可用 GitHub Pages）。
4. **商店素材**：至少 1 张真实 PNG 截图（建议 4+）、真实 PNG 商店徽标、说明与功能列表、年龄分级问卷。
5. **能力说明**：当前包声明 `runFullTrust` 和 `minibrowser://` 协议扩展；认证若询问，说明是自研浏览器需要本地文件/系统访问，不是隐藏行为。
6. **本地验证**：在干净机器/VM 上装包跑核心场景；跑 **Windows App Certification Kit（WACK）** 并修完失败项；键盘与屏幕阅读器基本场景过一遍。
7. **提交**： Partner Center 创建提交 → 定价与可用性、属性、年龄分级、包、商店一览、提交选项 → 提交认证。上传的是未签名/本地签名的 `.appx` 即可，商店会重签。

### 6.3 双轨结论

- NSIS：主交付已更新至 **0.1.126**，保持现有自更新通道与安装验证，**不受商店提交影响**。
- MSIX：0.1.121 自签包仅作本机/内测；拿到 Partner Center 身份后重打一个新版本用于提交，提交包不依赖 OV。
- 若最终不上架、改回 sideload：回到第 1–5 节买 OV + Token 的路线。
