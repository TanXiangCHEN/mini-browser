# Microsoft Store · W1 开发者账号与名称预留（需用户本人操作）

> 整理时间：2026-11-28。账号注册与名称预留涉及实名身份、付款资料与微软账号登录，
> **助手不能代做**；本文件把你能照着点的步骤、名称候选和回填信息一次列清。

## 0. 边界与前置结论

- 个人开发者账号 **免费**（微软官方文档：`storedeveloper.microsoft.com` 注册，账号永久有效）。
- 应用上架不需要购买 OV/EV 代码签名证书：认证通过后由 Microsoft 重新签名（已核实，与 W3+W9 打样结论一致）。
- 名称预留 **不需要应用已完成**，但预留后 **3 个月内不发布会被释放**；可以同时预留多个，提交时再选最终名。
- 即使商店搜索里查不到同名应用，也可能已被别人预留但未发布——**可用性只以 Partner Center 的「检查可用性」绿勾为准**。

## 1. 操作步骤（你本人执行）

### 1.1 注册开发者账号
1. 打开 <https://storedeveloper.microsoft.com>（官方文档入口：<https://learn.microsoft.com/zh-cn/windows/apps/package-and-deploy/publish-first-app>）。
2. 用你的 Microsoft 账号登录；选择 **个人 / Individual** 开发者（免费），不要选公司账号（需额外验证与费用）。
3. 按提示完成身份验证。提前准备：
   - 微软账号（建议开启两步验证）；
   - 政府签发的身份证件（身份证/护照）；
   - 自拍/人脸验证（按要求）；
   - 一个可接收验证码的手机号与邮箱。
4. 审核通常 1–2 个工作日。通过后进入 Partner Center → **应用和游戏（Apps & games）**。

### 1.2 预留名称
1. Partner Center → **应用和游戏** → **新建产品（New product）**。
2. 类型选 **MSIX 或 PWA 应用**（本项目产物是 `.appx`，不是 EXE/MSI 安装器，别选错）。
3. 输入候选名称 → 点 **检查可用性（Check availability）**；出现绿色对勾才继续。
4. 点 **保留产品名称（Reserve product name）**。重复操作把备选名也占住。
5. 记录：最终想用的名称、预留日期（3 个月倒计时从预留开始算）。

> 官方流程出处：<https://learn.microsoft.com/zh-cn/windows/apps/publish/publish-your-app/msix/reserve-your-apps-name>

## 2. 名称候选（按优先级）

| 优先级 | 名称 | 理由 / 风险 |
|---|---|---|
| 1 | **MiniBrowser**（无空格） | 与包名/协议名 `minibrowser` 一致，品牌统一；2026-11-28 在公开搜索中未看到同名商店应用，但仍须以 Partner Center 检查为准。 |
| 2 | **Mini Browser Lite** | 加限定词降低撞名概率；「Lite」暗示轻量，符合 local-first、小内核定位。 |
| 3 | **迷你浏览器 · 轻量版** | 中文名候选；中文字符更宽，商店展示会被截断，建议控制在 8 个汉字以内。 |
| 4 | **MiniBrowser 查询解析版** | 兜底；项目目录名是 `omnibox-queryparser`，若上面都被占可用它。 |

**不建议**：`Mini Browser`（通用词，最可能被预留）、`Chromium`/`Edge`/`Chrome` 等商标词（政策风险）、带版本号或表情符号的名称（政策明令避免）。

公开搜索说明：2026-11-28 用 Microsoft Store 搜索页与公开网页检索过 `Mini Browser` / `MiniBrowser` / `迷你浏览器`，**没有得到可确认的同名 PC 应用结果**；但公开搜索查不到不等于能预留，官方明确说明「已预留但未发布」的应用不会出现在搜索里。

## 3. 回填给助手的信息（拿到后我据此改 W8/W10）

请只发这些非敏感字段（**不要发密码、验证码、证件照片**）：

- [ ] 最终使用的商店名称（显示名）
- [ ] Publisher display name（发布者显示名）
- [ ] Publisher ID / Identity name（Partner Center 分配，形如 `CN=...` 与 `xxxxx.xxxxx`）
- [ ] 预留日期（判断 3 个月有效期）
- [x] **支持网址**：`https://github.com/TanXiangCHEN/mini-browser/issues`（2026-11-28 已回填；仓库公开后可匿名访问）
- [x] **隐私政策网址**：`https://tanxiangchen.github.io/mini-browser/privacy/`（2026-11-28 已回填路径；须仓库公开 + Pages 启用后实测）

身份四项仍未回填，因为只能由 Partner Center 分配，助手无法代查。`electron-builder.store.yml` 的身份字段仍是打样用的本地自签证书信息，**不能用于正式提交**。

### 3.1 仓库公开（需你本人在网页执行）

助手侧无可用接口：GitHub 工具集不含修改仓库可见性的操作，本机凭据读取被安全策略拦截。请依次操作：

1. 打开 <https://github.com/TanXiangCHEN/mini-browser/settings>，滚到 **Danger Zone** → **Change repository visibility** → **Make public**，按提示输入仓库名确认。
2. 打开 <https://github.com/TanXiangCHEN/mini-browser/settings/pages> → **Build and deployment** → Source 选 **Deploy from a branch** → 分支 `main`、目录 `/docs` → Save。
3. 告诉我已完成，我运行 `node scripts/check-store-metadata.mjs --url https://tanxiangchen.github.io/mini-browser/privacy/` 做匿名实测。

公开前安全审计已做：661 个跟踪文件无密钥/令牌/PFX/凭据文件，git 历史无敏感路径，`.workbuddy/`、签名材料、本机运行数据均在忽略列表中。公开会同时暴露完整提交历史，请确认上述结论后操作。

## 4. 阻塞关系

- W1 阻塞 W8（隐私政策与支持 URL 的发布主体）和 W10（提交审核）。
- W1 **不阻塞** W2–W7、W9：图标、双轨构建、自更新关闭、协议声明、外部依赖披露、数据路径验证与真机打样都已完成或可独立完成。
- 若个人开发者审核被拒或未通过：商店路线暂停，NSIS 版（0.1.76 更新通道）继续可用；替代签名方案见项目长期记忆中的 SignPath / 自签名内测路径。

## 5. 官方参考

- 发布第一个 Windows 应用（含免费账号与商店重签说明）：<https://learn.microsoft.com/zh-cn/windows/apps/package-and-deploy/publish-first-app>
- 为 MSIX 应用保留名称：<https://learn.microsoft.com/zh-cn/windows/apps/publish/publish-your-app/msix/reserve-your-apps-name>
- Microsoft Store 政策 10.2.1 / 10.2.2 / 10.2.4 / 10.5.1：<https://learn.microsoft.com/en-us/windows/apps/publish/store-policies>
