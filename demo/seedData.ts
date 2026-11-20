import type { StoreDocument } from "../src/recall";

/** 一天的毫秒数，播种时把「距今天数」换算成 lastVisit */
export const DAY_MS = 86_400_000;

export interface SeedEntry {
  id: string;
  url: string;
  title: string;
  body: string;
  visits: number;
  /** 距今多少天访问过，用于演示别名展开的「visits × 时间衰减」排序 */
  daysAgo: number;
}

/**
 * 示例数据：几十条真实站点。
 *
 * 所有 URL 均为真实存在的稳定页面（首页 / 栏目 / 榜单 / 文档），
 * 不使用编造的深链——避免地址栏直达候选落到目标站的 404 页。
 *
 * 其中两组是「同正文、不同 URL」：
 *  - MDN Fetch API 的中英文两个地址（2 个别名）；
 *  - 知乎热榜的 4 个入口地址（4 个别名，超出每 doc 3 条的上限，
 *    正文检索时会返回 3 条并带 moreAliases = 1）。
 */
const BODY_MDN =
  "fetch api promise request response headers json http network 网络 请求 响应 跨域";
const BODY_ZHIHU =
  "知乎 热榜 发现 关注 话题 热点 讨论 争议 社区 问答";

export const SEED_ENTRIES: readonly SeedEntry[] = [
  {
    id: "gh-actions",
    url: "https://docs.github.com/en/actions",
    title: "GitHub Actions 快速入门",
    body: "github actions workflow job step runner continuous integration deployment automation matrix secrets",
    visits: 18,
    daysAgo: 1,
  },
  {
    id: "ts-repo",
    url: "https://github.com/microsoft/TypeScript",
    title: "TypeScript · JavaScript that scales",
    body: "typescript javascript static typing compiler language service type checker editor tooling",
    visits: 26,
    daysAgo: 0,
  },
  {
    id: "mdn-fetch-zh",
    url: "https://developer.mozilla.org/zh-CN/docs/Web/API/Fetch_API",
    title: "Fetch API - MDN Web Docs（中文）",
    body: BODY_MDN,
    visits: 15,
    daysAgo: 2,
  },
  {
    id: "mdn-fetch-en",
    url: "https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API",
    title: "Fetch API - MDN Web Docs",
    body: BODY_MDN,
    visits: 9,
    daysAgo: 6,
  },
  {
    id: "mdn-grid",
    url: "https://developer.mozilla.org/zh-CN/docs/Web/CSS/CSS_Grid_Layout",
    title: "CSS Grid Layout 网格布局 - MDN",
    body: "css grid layout container track fr minmax auto-fit responsive web design 网格 布局",
    visits: 7,
    daysAgo: 4,
  },
  {
    id: "mdn-flex",
    url: "https://developer.mozilla.org/zh-CN/docs/Web/CSS/CSS_Flexible_Box_Layout",
    title: "Flexbox 弹性布局 - MDN",
    body: "css flexbox flex container justify-content align-items gap responsive layout 弹性 布局",
    visits: 6,
    daysAgo: 9,
  },
  {
    id: "node-fs",
    url: "https://nodejs.org/api/fs.html",
    title: "Node.js fs/promises 文件系统",
    body: "nodejs filesystem readfile writefile promises stream async api 文件 系统",
    visits: 11,
    daysAgo: 3,
  },
  {
    id: "react-hooks",
    url: "https://react.dev/reference/react",
    title: "React Hooks 官方文档",
    body: "react hooks useeffect usestate usememo component state effect frontend javascript",
    visits: 21,
    daysAgo: 1,
  },
  {
    id: "vue-composition",
    url: "https://cn.vuejs.org/guide/extras/composition-api-faq.html",
    title: "Vue 3 组合式 API",
    body: "vue composition api setup ref reactive computed watch effect component 前端 框架",
    visits: 8,
    daysAgo: 5,
  },
  {
    id: "vite-guide",
    url: "https://cn.vitejs.dev/guide/",
    title: "Vite 构建工具指南",
    body: "vite esbuild rollup dev server hmr fast build frontend bundler 前端 构建 性能",
    visits: 12,
    daysAgo: 2,
  },
  {
    id: "ts-handbook",
    url: "https://www.typescriptlang.org/docs/handbook/2/generics.html",
    title: "TypeScript 手册 · 泛型",
    body: "typescript generics type inference constraints conditional types handbook 泛型",
    visits: 5,
    daysAgo: 12,
  },
  {
    id: "rust-book",
    url: "https://doc.rust-lang.org/book/",
    title: "Rust 程序设计语言",
    body: "rust ownership borrowing lifetimes cargo crate memory safety systems programming",
    visits: 4,
    daysAgo: 20,
  },
  {
    id: "sqlite-fts",
    url: "https://www.sqlite.org/fts5.html",
    title: "SQLite FTS5 全文检索",
    body: "sqlite fts5 full text search bm25 tokenizer virtual table 全文 检索",
    visits: 10,
    daysAgo: 7,
  },
  {
    id: "pg-docs",
    url: "https://www.postgresql.org/docs/15/index.html",
    title: "PostgreSQL 15 文档",
    body: "postgresql database sql index query planner transaction replication 数据库",
    visits: 3,
    daysAgo: 30,
  },
  {
    id: "k8s-docs",
    url: "https://kubernetes.io/zh-cn/docs/concepts/",
    title: "Kubernetes 概念 · Pod 与 Service",
    body: "kubernetes pod service deployment container orchestration cluster 容器 编排",
    visits: 5,
    daysAgo: 15,
  },
  {
    id: "docker-docs",
    url: "https://docs.docker.com/get-started/",
    title: "Docker 入门 · 容器与镜像",
    body: "docker container image build dockerfile compose registry 容器 镜像",
    visits: 6,
    daysAgo: 10,
  },
  {
    id: "nginx-docs",
    url: "https://nginx.org/en/docs/http/ngx_http_proxy_module.html",
    title: "Nginx 反向代理配置",
    body: "nginx reverse proxy upstream location server config 反向代理 配置",
    visits: 2,
    daysAgo: 45,
  },
  {
    id: "deno-manual",
    url: "https://deno.land/manual",
    title: "Deno 手册",
    body: "deno runtime typescript permissions module url secure",
    visits: 1,
    daysAgo: 60,
  },
  {
    id: "zhihu-hot-main",
    url: "https://www.zhihu.com/hot",
    title: "知乎热榜 - 知乎",
    body: BODY_ZHIHU,
    visits: 9,
    daysAgo: 1,
  },
  {
    id: "zhihu-hot-share",
    url: "https://www.zhihu.com/hot?utm_source=share",
    title: "知乎热榜（分享链接）",
    body: BODY_ZHIHU,
    visits: 4,
    daysAgo: 3,
  },
  {
    id: "zhihu-hot-mobile",
    url: "https://www.zhihu.com/hot?utm_medium=mobile",
    title: "知乎热榜（移动版）",
    body: BODY_ZHIHU,
    visits: 2,
    daysAgo: 12,
  },
  {
    id: "zhihu-hot-app",
    url: "https://www.zhihu.com/hot?from=app",
    title: "知乎热榜（App 入口）",
    body: BODY_ZHIHU,
    visits: 1,
    daysAgo: 25,
  },
  {
    id: "zhihu-column",
    url: "https://zhuanlan.zhihu.com",
    title: "知乎专栏",
    body: "知乎 专栏 文章 写作 创作者 内容 社区",
    visits: 3,
    daysAgo: 8,
  },
  {
    id: "juejin-frontend",
    url: "https://juejin.cn/frontend",
    title: "掘金 · 前端",
    body: "juejin 掘金 前端 技术 社区 文章 沸点 后端",
    visits: 4,
    daysAgo: 6,
  },
  {
    id: "csdn-home",
    url: "https://www.csdn.net",
    title: "CSDN · 专业开发者社区",
    body: "csdn 博客 技术 文章 开发者 社区 问答 nodejs",
    visits: 2,
    daysAgo: 18,
  },
  {
    id: "bilibili-popular",
    url: "https://www.bilibili.com/v/popular/all",
    title: "哔哩哔哩 · 热门视频",
    body: "bilibili 哔哩哔哩 视频 弹幕 热门 频道 浏览器 地址栏",
    visits: 14,
    daysAgo: 1,
  },
  {
    id: "sspai-home",
    url: "https://sspai.com",
    title: "少数派 · 数字生活指南",
    body: "少数派 效率 数字 工具 攻略 生活 omnibox",
    visits: 5,
    daysAgo: 4,
  },
  {
    id: "v2ex-home",
    url: "https://www.v2ex.com",
    title: "V2EX · 创意工作者社区",
    body: "v2ex 程序员 创意 工作 分享 讨论",
    visits: 3,
    daysAgo: 11,
  },
  {
    id: "ruanyf-weekly",
    url: "https://www.ruanyifeng.com/blog/2024/06/weekly-issue-300.html",
    title: "阮一峰 · 科技爱好者周刊",
    body: "阮一峰 周刊 科技 前端 开源 资讯",
    visits: 8,
    daysAgo: 5,
  },
  {
    id: "stackoverflow-browser",
    url: "https://stackoverflow.com/questions/tagged/browser",
    title: "Newest 'browser' Questions - Stack Overflow",
    body: "stackoverflow browser omnibox autocomplete ranking url search question",
    visits: 7,
    daysAgo: 14,
  },
  {
    id: "npm-typescript",
    url: "https://www.npmjs.com/package/typescript",
    title: "typescript - npm",
    body: "npm typescript package registry install dependency javascript",
    visits: 13,
    daysAgo: 2,
  },
  {
    id: "youtube-browser",
    url: "https://www.youtube.com/results?search_query=how+browsers+work",
    title: "How browsers work - YouTube",
    body: "youtube video search results browser engine chromium",
    visits: 2,
    daysAgo: 22,
  },
  {
    id: "x-typescript",
    url: "https://x.com/typescript",
    title: "TypeScript (@typescript) / X",
    body: "twitter x typescript announcements updates social",
    visits: 3,
    daysAgo: 9,
  },
  {
    id: "hn-front",
    url: "https://news.ycombinator.com/",
    title: "Hacker News",
    body: "hacker news technology startup programming discussion ycombinator",
    visits: 9,
    daysAgo: 1,
  },
  {
    id: "baidu",
    url: "https://www.baidu.com/",
    title: "百度一下，你就知道",
    body: "百度 搜索 中文 网页 资讯 图片",
    visits: 16,
    daysAgo: 0,
  },
  {
    id: "jd",
    url: "https://www.jd.com/",
    title: "京东 - 多快好省",
    body: "京东 购物 商城 家电 数码 物流 电商",
    visits: 6,
    daysAgo: 3,
  },
  {
    id: "taobao",
    url: "https://www.taobao.com/",
    title: "淘宝网 - 淘！我喜欢",
    body: "淘宝 购物 电商 商品 店铺 天猫",
    visits: 4,
    daysAgo: 5,
  },
  {
    id: "netease-music",
    url: "https://music.163.com/",
    title: "网易云音乐",
    body: "网易云音乐 音乐 歌单 评论 播放器",
    visits: 11,
    daysAgo: 2,
  },
  {
    id: "douban-movie",
    url: "https://movie.douban.com/",
    title: "豆瓣电影",
    body: "豆瓣 电影 评分 影评 榜单",
    visits: 5,
    daysAgo: 7,
  },
  {
    id: "weibo-hot",
    url: "https://s.weibo.com/top/summary",
    title: "微博热搜榜",
    body: "微博 热搜 话题 明星 新闻",
    visits: 6,
    daysAgo: 1,
  },
  {
    id: "xiaohongshu",
    url: "https://www.xiaohongshu.com/explore",
    title: "小红书 - 你的生活指南",
    body: "小红书 笔记 种草 生活 分享 攻略",
    visits: 8,
    daysAgo: 2,
  },
  {
    id: "google",
    url: "https://www.google.com/",
    title: "Google",
    body: "google search engine web search results",
    visits: 30,
    daysAgo: 0,
  },
  {
    id: "bing",
    url: "https://www.bing.com/",
    title: "Bing 搜索",
    body: "bing search engine microsoft web results",
    visits: 7,
    daysAgo: 2,
  },
  {
    id: "figma",
    url: "https://www.figma.com/",
    title: "Figma: The Collaborative Interface Design Tool",
    body: "figma design collaborative interface prototyping ui tool",
    visits: 4,
    daysAgo: 13,
  },
  {
    id: "notion",
    url: "https://www.notion.so/",
    title: "Notion – Your connected workspace",
    body: "notion workspace notes docs database collaboration",
    visits: 5,
    daysAgo: 6,
  },
  {
    id: "yuque",
    url: "https://www.yuque.com/",
    title: "语雀 · 专业的云端知识库",
    body: "语雀 知识库 文档 协作 云端 笔记",
    visits: 3,
    daysAgo: 16,
  },
];

/** 转换成落盘索引的写入结构（lastVisit 由「距今天数」换算） */
export function toStoreDocuments(
  entries: readonly SeedEntry[] = SEED_ENTRIES,
  now = Date.now(),
): StoreDocument[] {
  return entries.map((e) => ({
    id: e.id,
    url: e.url,
    title: e.title,
    body: e.body,
    visits: e.visits,
    lastVisit: now - e.daysAgo * DAY_MS,
  }));
}

/** 热表 / Trie 需要的字段 */
export function toMemoryDocuments(
  entries: readonly SeedEntry[] = SEED_ENTRIES,
  now = Date.now(),
): Array<{ id: string; url: string; title: string; visits: number; lastVisitMs: number }> {
  return entries.map((e) => ({
    id: e.id,
    url: e.url,
    title: e.title,
    visits: e.visits,
    lastVisitMs: now - e.daysAgo * DAY_MS,
  }));
}
