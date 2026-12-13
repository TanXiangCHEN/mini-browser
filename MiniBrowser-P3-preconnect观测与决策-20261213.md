# P3 · preconnect/dns-prefetch 可行性观测与决策（2026-12-13）

## 结论先行

**P3 的收益前提在当前两个真实站点上都不成立，建议不做。**

P3 的原始设想是：从 P0 基线统计高频图片 CDN，在 `content-preload` 注入 `preconnect`/`dns-prefetch` 提前建连。但观测发现：

1. 两站都已在自己的 HTML `<head>` 里声明了 `dns-prefetch`，且覆盖了绝大多数图片 host——浏览器原生已经做了这件事。
2. 高频图片 host 是**站点私有**的（腾讯 `inews.gtimg.com`、阿里 `img.alicdn.com`），不是跨站通用 CDN。在通用 preload 里硬编码这些域名，对其他站点全是无效连接。
3. 冷启动的字节消耗集中在单一主 host（腾讯 168KB / 阿里 983KB），但热轮缓存命中后字节归零——**瓶颈在缓存，不在连接握手**。preconnect 省的 DNS/TCP/TLS 握手，相对 680KB~983KB 的传输是零头。

## 观测方法

- 复用已验证能跑通的 `scripts/perf-image-baseline.mjs` 真机探针（Electron + 隔离 userData + 真实站点）。
- 在子进程加一段**纯观测**脚本：读 `performance.getEntriesByType('resource')`，按 host 聚合图片请求（count/bytes/hit/opaque）。不注入、不改页面 DOM、不改任何生产代码。
- 站点：`https://news.qq.com`、`https://www.aliyun.com`，各冷/热两轮。

## 实测数据

### 腾讯新闻 · news.qq.com

| host | 冷轮图片数 | 字节 | 热轮图片数 | 站点已声明 dns-prefetch |
|---|---|---|---|---|
| `inews.gtimg.com` | 36 | 168,824 | 36 | ✅ 是 |
| `mat1.gtimg.com` | 5 | 0 | 6 | ✅ 是 |
| `wfiles.gtimg.cn` | 3 | 0 | 3 | ❌ |
| `h.trace.qq.com` | 4 | 0 | 3 | ❌ |
| `puui.qpic.cn` | 2 | 0 | 2 | ❌ |
| `vfiles.gtimg.cn` | 1 | 0 | 1 | ❌ |
| `adsmind.gdtimg.com` | 1 | 0 | 1 | ❌ |

站点 head 已有：`<link rel="dns-prefetch" href="mat1.gtimg.com">`、`i.news.qq.com`、`inews.gtimg.com`（preconnect 计数 0，dns-prefetch 计数 3）。**主 host 已被站点自己预解析。**

### 阿里云 · www.aliyun.com

| host | 冷轮图片数 | 字节 | 热轮图片数 | 站点已声明 dns-prefetch |
|---|---|---|---|---|
| `img.alicdn.com` | 29 | 0（全命中） | 46 | ❌ |
| `website.alyasset.com` | 1 | 0 | 1 | ✅ 是 |
| `log.mmstat.com` | 1 | 0 | 1 | ❌（统计域） |

站点 head 已有：`dns-prefetch` ×3（`gm.mmstat.com`、`website.alyasset.com`、`cloud-assets.alicdn.com`）。`img.alicdn.com` 虽未被显式声明，但冷轮 29 张全部缓存命中（bytes=0）——**没有连接握手需求，preconnect 无用武之地**。

## 三个决定性判断

1. **站点已自优化**：大型站点自己就在 head 声明 dns-prefetch，浏览器原生执行。我们通用层再注入，对高频 host 是重复劳动。
2. **host 不通用**：腾讯、阿里各用各的私有 CDN。通用浏览器不能硬编码这些域名——对访问其他站点的用户，这些 preconnect 全是提前握手到无关服务器，浪费 + 泄露 IP。
3. **瓶颈不在握手**：冷启动字节集中在单 host（168KB / 983KB），热轮命中后归零。preconnect 省的是 DNS/TCP/TLS（几十 ms 级），对传输+解码瓶颈无实质帮助，且提前握手有隐私代价（CDN 提前看到用户 IP）。

## 隐私权衡（若坚持做）

preconnect 会让浏览器提前对目标域名完成 TLS 握手 = 提前把用户 IP 暴露给该 CDN，即使页面最终没用到该资源。这与项目「隐私红线：默认关、零外发」的基调冲突。dns-prefetch 影响更小（只解析 DNS，不握手），但同样有 DNS 查询暴露。

## 落地选项（待用户拍板）

- **A. 不做 P3（推荐）**：保留 P0 基线 + P1 跳过嗅探 + P2 属性注入的成果。数据已证伪 P3 收益前提。
- **B. 只做观测能力沉淀**：把本次 host 聚合脚本并入 P0 采集器（新增 `imgHosts` 字段），供后续调参用，零注入、零隐私代价。
- **C. 仍要注入**：限定「仅同源 + 站点已声明的 dns-prefetch 才升级为 preconnect」，且不硬编码任何站点域名。收益极小、需真机 A/B 验证，且要重新评估隐私口径。

## 证据

- `release/image-baseline-hosts-qq-news.qq.com.json`
- `release/image-baseline-hosts-ali-www.aliyun.com.json`
- 探针脚本增强：`scripts/perf-image-baseline-child.mjs`（新增 HOST_SCRIPT 纯观测）

复跑：`node scripts/perf-image-baseline.mjs <url> <label>`
