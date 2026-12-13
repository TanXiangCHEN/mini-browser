# 迷你浏览器 · 图片渲染基线（真实站点）— 2026-12-13

## 口径（先说清楚测的是什么）

- **真机加载回读**：项目自带 Electron（Chromium）真实加载站点，用应用里同一份 `createPerfCollector` 读 `PerformanceResourceTiming` 聚合。是 DOM/浏览器内部计时，**不是真人肉眼体验、不是点击流**。
- **隔离环境**：全新临时 userData + 独立 partition（`persist:img-baseline`），空缓存冷启动，不碰用户真实数据/登录态/缓存。
- **冷/热两轮**：同一分区连续加载同一 URL 两次；第二轮期望命中磁盘缓存，作为缓存收益的对照。
- **P0-A 动画项不在此探针范围**：用户语境里的“P0-A”指图片基线采集；`check-perf.mjs` 里的 `P0-A（起始页动画隐藏即停）` 是另一项启动优化，且后台窗口 CSS 动画不推进（已知环境坑），真实站点图片基线不依赖动画，故未纳入。

## 采集字段定义

`images{count, bytes, total, max, avg, cacheHit, opaque}`
- `count`：识别到的图片资源数（`initiatorType=img` 或 URL 路径带图片扩展名，覆盖 CSS 背景图）
- `bytes`：实际传输字节之和
- `cacheHit`：`transferSize=0 且 encodedBodySize>0`（真·命中缓存）
- `opaque`：三项字节全为 0（跨域无 Timing-Allow-Origin，浏览器遮蔽——**测不出，不算命中**）
- `max/avg`：单张图片 `duration` 峰值/均值

## 实测数据

### 样本 1：腾讯新闻 `https://news.qq.com`（新闻信息流，图片密集）

| 轮次 | 图片数 | 传输字节 | 缓存命中 | 遮蔽(opaque) | 最慢单张 | 图片总耗时 | 页面 load |
|---|---|---|---|---|---|---|---|
| 冷启动 | 51 | 680,540 B | 0 | 25 | 443 ms | 5,439 ms | 2,734 ms |
| 热启动 | 51 | 900 B | 23 | 25 | 41 ms | 159 ms | 561 ms |

- 冷→热：传输字节 **-99.9%**，最慢单张 **443→41 ms（-91%）**，页面 load **2,734→561 ms（-79%）**。
- 25 张 opaque 恒定：跨域图片 CDN 无 TAO，字节被遮蔽；P0 口径诚实标为“测不出”，未混入命中数。
- DOM `<img>` 95 个，Performance 采到 51 条——约 44 张是视口外懒加载图，未发起请求。

### 样本 2：阿里云官网 `https://www.aliyun.com`（企业站，大图 + 大量装饰图）

| 轮次 | 图片数 | 传输字节 | 缓存命中 | 遮蔽(opaque) | 最慢单张 | 图片总耗时 | 页面 load |
|---|---|---|---|---|---|---|---|
| 冷启动 | 33 | 983,173 B | 0 | 3 | 172 ms | 1,856 ms | 1,222 ms |
| 热启动 | 48 | 0 B | 47 | 1 | 33 ms | 33 ms | 408 ms |

- 冷→热：传输字节 **983KB→0**，命中 47 张，图片总耗时 **-98%**。
- 热轮 `count` 33→48：页面动态加载了更多图，但全部命中缓存。
- DOM `<img>` 260 个 vs Performance 33~48 条：**绝大多数是懒加载未触发**——说明 Chromium 原生懒加载已在工作，P2 再注入 `loading=lazy` 的边际收益很小。

## 结论与可执行判断

1. **缓存是图片速度的决定性因素**，两个站点都验证了：冷启动单张峰值 172~443ms，命中缓存后降到 33~41ms。当前 512MB 磁盘缓存 + 未禁用 HTTP 缓存的策略工作正常，**不需要动缓存配置**。
2. **P1（跳过 image 媒体嗅探）价值吻合**：冷启动 51~33 张图，每张原本都要跑一遍 `maybeRecordMedia` 里的 `isMediaFile`/`isSegmentUrl`；`seg-N.jpg` 还会被误判成分片。改动后这些无效判定消失。
3. **P2（注入 decoding=async/loading=lazy）建议暂缓**：DOM 里大量图片本就没触发加载（腾讯 95→51、阿里云 260→33），Chromium 原生懒加载已生效；强行改页面 DOM 突破 content-preload 安全边界，收益不明确、风险不低。
4. **后续若要优化冷启动**：真正的短板是首屏 51 张图 / 680KB（腾讯）和 33 张图 / 983KB（阿里云）的首次下载，属于网络与站点自身资源体积，应用层可做的有限；可评估的方向是 HTTP/2 并发、`preconnect` 图片 CDN（P3），但收益需另立基线验证。

## 证据文件

- `release/image-baseline-baseline-news.qq.com.json`
- `release/image-baseline-baseline-www.aliyun.com.json`
- 采集脚本：`scripts/perf-image-baseline.mjs`（驱动）+ `scripts/perf-image-baseline-child.mjs`（子进程，复用真实 collector）
- 复跑：`node scripts/perf-image-baseline.mjs <url> <label>`，如 `node scripts/perf-image-baseline.mjs https://news.qq.com after`

## 诚实声明

- 单次冷/热各一轮，样本量 1，用于建立可比基线口径，**不构成统计显著性结论**；调参请用 `scripts/perf-baseline.mjs` 的多轮 + 噪声带流程。
- 腾讯新闻/阿里云均为公开站点，回读的是浏览器计时，未登录、未提交任何表单。
- 两份证据 `allPass=true`（采集链路成功 + images 有数据），但这是“采集成功”判定，不是“渲染快”判定。
