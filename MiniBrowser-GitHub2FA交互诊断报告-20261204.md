# MiniBrowser GitHub 2FA 页面交互诊断报告

日期：2026-12-04 17:21–17:27
触发：用户选择方案 2「重启迷你浏览器并抓诊断」
结论一句话：**不是迷你浏览器的 bug，是 GitHub 改了 2FA 设置路径，旧链接返回 404；404 页上的 “Select” 是语言切换按钮。**

---

## 1. 做了什么

1. 停掉全部 5 个旧实例（`omnibox-queryparser`，PID 7688 / 12884 / 22864 / 29032 / 32540）。
2. 用安装版 exe + **同一份默认用户数据目录** + `--remote-debugging-port=9222` 重新启动，并清除沙箱代理环境变量，模拟从桌面正常启动的环境。
3. 通过 CDP 连上真实实例，导航到出问题的 URL，抓：页面状态、按钮属性、遮挡层、JS 异常、网络请求；实测 DOM 点击、真实鼠标点击、刷新。
4. 逐路径探测登录态与 GitHub 当前 2FA 入口，并在正确页面上复验。

## 2. 关键证据

| 检查项 | 结果 |
|---|---|
| 重启后登录态 | **完好**。`github.com/` 显示 Dashboard；`settings/profile` 显示 “TanXiangCHEN (TanXiangCHEN) settings” |
| 旧 URL `/settings/two-factor-authentication/set-up` | 主文档 **404**，标题 `Page not found · GitHub`，body 仅 1046 字符 |
| 旧页上的 “Select” | 只有 1 个：`English English - Select language`，即页脚**语言切换按钮**；点击后 URL 不变 |
| 刷新行为 | 66 个请求，**0 pending / 0 failed**，65 个 2xx；仅有主文档 404 |
| JS 异常 / console error | **0 / 0**；只有 GitHub 自身 preload 警告和 404 资源提示 |
| 遮挡层 | 仅 GitHub 404 页装饰性绝对定位 DIV/IMG，无产品注入浮层 |
| CDP 调试通道 | 端口 9222 正常，浏览器 `Chrome/156.0.8078.100`；重启后“刷新卡住”**未复现** |

## 3. 真正的 2FA 入口

从 `https://github.com/settings/security`（**200**）页面 DOM 提取到：

```
Enable two-factor authentication  →  /settings/two_factor_authentication/setup/intro
```

注意正确路径是**下划线 `two_factor_authentication` + `setup/intro`**，不是连字符 `two-factor-authentication` 加 `set-up`。

验证结果：

- 文档状态 **200**，标题 `Configure two-factor authentication`，页面正文含 “Setup authenticator app / Scan the QR code / Alternative 2FA option: SMS authentication … Select”。
- 真实 `Select` 按钮 `disabled=false`，可见副本坐标约 `(888, 873)`，尺寸 71×32 —— **在页面底部，需要滚动下去才能点到**；另有一个 `(0,0)` 的隐藏响应式副本。
- Runtime 异常 0。

## 4. 结论与建议

- 之前“Select 点不动”：点的是 404 页语言按钮，本来就没有导航行为。
- 之前“刷新卡住”：重启后抓包 0 pending / 0 failed，网络层完全正常；旧实例可能为瞬时 UI 状态，未复现、无代码层证据。
- **不需要改迷你浏览器代码，不需要重新打包。**
- 建议：在已重启的浏览器地址栏打开
  `https://github.com/settings/two_factor_authentication/setup/intro`，滚动到底部点 `Select`，优先选 Authenticator app；账户 2FA 截止 2027-01-05，PAT 推送凭据不受影响。

## 5. 交付物与现场状态

- 诊断脚本：`.tmp/diag-live-github.mjs`（重启+主诊断）、`diag-live-github2.mjs`（登录态/路径探测）、`diag-live-github3.mjs`（入口提取）、`diag-live-github4.mjs`（正确页复验）。
- 结构化结果：`.tmp/diag-live-github-result.json`、`diag-live-github2-result.json`、`diag-live-github3-result.json`、`diag-live-github4-result.json`。
- 截图：`.tmp/diag-live-github.png`（404 页底部，可见语言按钮）。
- 浏览器保持运行：主窗口 PID 28152，CDP 9222 可用，当前停在正确的 2FA 配置页。

## 6. 追加：点击 Select 的结果（17:27–17:30）

- 按钮真实身份：`<button data-action="click:two-factor-setup-switch-selection#switchMethodSms" type="button">Select</button>`，是 GitHub Catalyst `data-action` 驱动（不是 React fiber），可见副本坐标约 `(888, 480)`，命中测试 `hitIsSelf=true`。
- 点击**已生效**：触发 `/settings/two_factor_authentication/setup/initiate` 请求（200），页面正文从 832 字符增至 2103，界面切到 **Setup SMS authentication** 步骤。注意 GitHub 用前端向导切换步骤，**URL 仍是 `/setup/intro`**，不能靠 URL 判断点击是否生效。
- 当前表单状态：国家/地区区号下拉（默认 `United States +1`，103 个选项）、手机号输入框 `name=number`（空）、`Send authentication code` 按钮处于**禁用**（未填号码）；下方仍保留 `Authenticator app … Select` 可切回。
- 未填写手机号、未发送验证码、未完成绑定——敏感信息留给用户在界面上自行操作。
- 证据：`.tmp/click-github-2fa-select*.mjs`、`.tmp/diag-select-hydration.mjs`、`.tmp/diag-select-initiate.mjs`、`.tmp/diag-sms-step.mjs` 及同名 `*-result.json`；截图 `.tmp/github-2fa-after-select.png`、`.tmp/github-2fa-sms-step.png`。

## 7. 收尾：2FA 绑定成功（17:44–17:51）

- 17:44 浏览器重启后重新打开 `/setup/intro`，回到第 1 步二维码页，验证码框 `name=otp` 为空、`Continue` 禁用（重启会刷新密钥，之前扫的码可能失效）。证据 `.tmp/resume-github-2fa-result.json`、截图 `.tmp/github-2fa-resume.png`。
- 用户选择自己在界面填验证码并点 `Continue`。17:51 用户截图确认成功横幅：**"You have enabled two-factor authentication using your authenticator app."**，页面进入 "Don't get locked out, configure additional authentication methods"（Passkeys / Security keys / GitHub Mobile），底部 `Done` 按钮。
- 尝试代点 `Done` 时浏览器进程已退出（脚本退出清理子进程，CDP 9222 关闭），未点击。`Done` 仅关闭向导，不影响启用结果。
- **最终结论：GitHub 账户 2FA 已用验证器 App 成功绑定，任务闭环。** 无需改代码、无需重新打包。建议用户妥善保存恢复码（recovery codes），并按需配置 Passkey 作为备用 2FA 方式。
