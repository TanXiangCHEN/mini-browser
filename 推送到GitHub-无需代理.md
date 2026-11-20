# 推送到 GitHub 私库 —— 不需要代理

> 结论先说：**你不需要装代理就能推代码。**
> 实测本机浏览器打不开 github.com，但 Git 协议稳定可用（`git ls-remote` 连续 6 次全成功）。
> 原因是两条链路不同：浏览器走完整 HTTPS 页面加载（含大量静态资源），
> Git 只走最小 HTTPS 请求（smart HTTP 协议），抗干扰能力差很多。

---

## 一、先建仓库（这一步需要你操作）

浏览器打不开 GitHub，所以**去手机上建**，或用你平时能访问 GitHub 的设备：

1. 打开 https://github.com/new
2. Repository name 填：`minibrowser`
3. **必须选 Private**
4. **不要**勾选 "Add a README file"（会与本地历史冲突）
5. 点 Create repository

建完拿到地址，形如：
```
https://github.com/你的用户名/minibrowser.git
```

---

## 二、配置远端并推送

把下面的 `你的用户名` 换成实际值：

```bash
cd "C:\Users\谭向晨\Desktop\hhhhhhhhh"

git remote add origin https://github.com/你的用户名/minibrowser.git
git branch -M main
git push -u origin main
```

第一次 push 会要求认证。**密码不能用账号密码**，必须用 Personal Access Token：

### 申请 Token（同样在手机上做）

1. 打开 https://github.com/settings/tokens
2. Generate new token → **Classic**
3. Note 随便填，Expiration 选 90 天
4. 勾选权限：**`repo`**（整块勾上即可）
5. 生成后**立刻复制**（只显示一次）

### 填入认证

- Username：你的 GitHub 用户名
- Password：**粘贴刚才的 token**（不是登录密码）

Windows 会弹凭证管理器，首次填完会记住，之后不必再填。

---

## 三、如果 push 卡住或失败

Git 协议实测可用，但阻断是断续的。失败就**重试**，通常第二次能过：

```bash
git push -u origin main
```

仍然失败时，换官方备用通道（SSH over 443，实测握手成功）：

```bash
# 1) 生成密钥（一路回车即可）
ssh-keygen -t ed25519 -C "minibrowser"

# 2) 复制公钥内容
cat ~/.ssh/id_ed25519.pub

# 3) 在手机上打开 https://github.com/settings/keys → New SSH key → 粘贴 → Add
# 4) 改用 SSH，并强制走 443 端口（HTTPS 被限制时用这个）
git remote set-url origin git@github.com:你的用户名/minibrowser.git

# 在 ~/.ssh/config 里加：
#   Host github.com
#     HostName ssh.github.com
#     Port 443
#     User git

git push -u origin main
```

> `ssh.github.com:443` 是 GitHub 官方文档列出的备用端口，专为 HTTPS/22 端口被限的环境准备。

---

## 四、推上去之后

1. 打开仓库 → **Actions** 标签
2. 应该能看到 `CI` 工作流自动开始跑（`.github/workflows/ci.yml` 已提交）
3. 四个 job：`静态检查` / `单元测试` / `安全门禁` / `打包配置校验`
4. 若显示 "Workflows aren't being run on this forked repository" 之类提示，
   去 Settings → Actions → General，确认允许运行

首次跑预计 5–8 分钟。本地已验证四个 job 的每条命令都能通过，
所以预期是绿的；若红了，大概率是环境差异（Node 版本、缺 Electron 二进制），
把报错发我。

---

## 五、不需要做的事

| 不用做 | 原因 |
|---|---|
| 装翻墙代理客户端 | Git 协议本来就通，实测 6/6 成功 |
| 开 `OMNIBOX_DOH=1` | 实测对本类阻断无效 |
| 改 hosts / 固定 IP | 阻断按时间窗切换，固定 IP 反而失去回退（实测单 IP 4/4 全失败） |
| 把 release/ 或 node_modules/ 传上去 | 已在 `.gitignore` 排除，仓库只有 282 个文件、约 15MB |

---

## 附：仓库现状

```
commit 数：5
文件数：282
体积：约 15 MB（已排除 node_modules 1.2G / release 942M / .tmp 1.3G）
```

已经提交的内容包含 T2（IPC 来源校验 84/84）、T3（版本 0.1.<buildSeq>）、
T4（下载面板搜索）、T5（CI + lint）、网络自动重试，以及 README 与签名决策文档。
