# MiniBrowser · W1 身份回填完成与 W10 提交交接（2026-12-10）

## 1. 本轮完成的事

- **W1 开发者账号**：实名审核通过，可登录 Partner Center。
- **W1 名称预留**：`Mini Browser Lite` 预留成功（Store ID `9N540GXQNR`，类型 MSIX or PWA app，状态 In draft）。候选优先级 1 的 `MiniBrowser` 已被占用，改用候选 2。
- **W1 身份四项**：全部回填真实值，一键命令 `npm run store:identity` 执行完毕，两道门禁（提交元数据 30/30、MSIX 静态契约 15 PASS）通过。
- **W8 重打 AppX**：用真实身份重新构建，产出未签名打样包，manifest 身份与 Partner Center 逐项核对一致。

## 2. 真实身份值（来自 Partner Center → Product identity）

| 字段 | 值 |
|---|---|
| Package/Identity/Name | `MiniBrowser.MiniBrowserLite` |
| Package/Identity/Publisher | `CN=FED36819-3501-4757-AC8F-4EA4991F60D4` |
| Package/Properties/PublisherDisplayName | `MiniBrowser` |
| 应用显示名（displayName） | `Mini Browser Lite` |
| Package Family Name (PFN) | `MiniBrowser.MiniBrowserLite_41069ejt6ymm` |
| Package SID | `S-1-15-2-3297041303-4212638037-2881588671-636524043-2032013806-2729068703-1132910317` |
| Store ID | `9N540GXQNR` |
| 预留日期 | 2026-12-10（3 个月有效期至 2027-03-10） |

> 这些是公开身份字段，非密钥/证书私钥。密码、验证码、证件照片从未写入仓库。

## 3. AppX 产物状态

| 项 | 值 |
|---|---|
| 产物 | `release/store/0.1.157/MiniBrowser-0.1.157-Store.appx` |
| 大小 | 195.6 MB |
| sha256（签名前） | `a4a33089ead86dbfea72c696944d411cd0351ea438695c6d78816dae9acc9f59` |
| 版本 / buildSeq | 0.1.157 / 157（商店轨独立递增，未动 NSIS 的 0.1.156） |
| 签名 | **未签名**——正式上架由微软重签，符合预期 |

manifest 实测（`AppxManifest.xml`）：
```
<Identity Name="MiniBrowser.MiniBrowserLite" ProcessorArchitecture="x64"
  Publisher="CN=FED36819-3501-4757-AC8F-4EA4991F60D4" Version="0.1.157.0" />
<DisplayName>Mini Browser Lite</DisplayName>
<PublisherDisplayName>MiniBrowser</PublisherDisplayName>
```

`msix:check:built` 15 PASS / 1 FAIL，唯一 FAIL 是"appx 仍未签名"——本地签名只用于 sideload 打样，且本机自签证书 Subject 是旧的 `CN=Mini Browser Local Signing (Internal Testing)`，与新的微软 Publisher 不一致，强签会做出装不上的包。**正式提交不要本地签名，直接上传未签名包，由微软重签。**

## 4. W10 提交动作清单（需你本人在 Partner Center 操作）

1. 进 `9N540GXQNR` 产品 → **Submit your product → Start submission**。
2. 上传 `release/store/0.1.157/MiniBrowser-0.1.157-Store.appx`（未签名包直接传）。
3. 填 **Pricing**：Free。
4. 填 **Properties / 类别**：主类 Productivity 或 Browsers，勿选游戏。
5. 填 **Store listing**：显示名会用预留的 `Mini Browser Lite`；描述、截图对照真实功能（见 `docs/MSIX-提交元数据.md` 第 3 节外部依赖披露段）。
6. 填 **Age rating** 问卷。
7. 填 **App capabilities**：`runFullTrust` 说明按 `docs/MSIX-提交元数据.md` 第 5 节；引擎说明 Chromium 156（Electron 45）。
8. 确认 **隐私政策 URL** `https://tanxiangchen.github.io/mini-browser/privacy/` 与支持 URL `https://github.com/TanXiangCHEN/mini-browser/issues` 已填。
9. 提交审核，等 1–3 工作日。反馈按需整改。

## 5. 边界与如实说明

- **未做真人登录/提交实测**：Partner Center 的点击操作由你本人完成，助手侧只做到"身份回填 + AppX 重打 + 静态门禁 + manifest 核对"。
- **账号密码安全**：对话中曾明文出现账号密码，建议注册事项完成后**立即修改该密码**，并开启 Microsoft 账号两步验证。
- **隐私政策公开 URL 未本轮实测**：`store:meta:check` 有 2 条 WARN（截图素材不在场、政策 URL 本轮未实测），提交前建议用 `--url` 参数验一次，或确认此前 28/28 实测仍有效。
- **NSIS 版不受影响**：0.1.156 安装态与更新通道未改动，商店轨是独立目录 `release/store/`。

## 6. 提交后的验收

- 应用上架后，商店版"检查更新"入口显示"由 Microsoft Store 管理"。
- 商店版运行时无 CLI 入口、自检 PASS（`msix:check:built` 已静态验证）。
