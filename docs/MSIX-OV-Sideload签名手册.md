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
| MSIX 打包链路 | 已验证：`npm run build:store` 产出 0.1.120，195.3 MB，`msix:check` 15/15 PASS |
| 产物 | `release/store/0.1.120/MiniBrowser-0.1.120-Store.appx`（sha256 `08c7ff20...`，**未签名**） |
| 签名门禁 | `msix:check:built` 15 PASS / 1 FAIL（唯一 FAIL = 未签名，符合预期） |
| OV 证书 | **缺**（硬阻塞）— 需用户提供 |
| NSIS 主交付 | 0.1.119 不变，已安装验证；双轨互不污染 |
