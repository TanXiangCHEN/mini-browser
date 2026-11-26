/**
 * 诱饵浏览数据（隐私防护 P1）。
 *
 * 目的：本机引擎服务若被公网访问，外界用 /api/query 只能召回这里的假访问记录，
 * 真实浏览历史（demo/.data/index.db）永不出现在非本机请求的结果里。
 *
 * 设计约束：
 *  1) 与 seedData.ts 的真实种子**零交集**——用大众生活站点，不用开发者技术站；
 *  2) 跨进程重启稳定：用固定 seed 的伪随机生成 visits / daysAgo，
 *     否则每次启动数据都变，反而暴露"这是伪造数据"；
 *  3) URL 都是可访问的稳定首页/栏目页，不让点开就 404；
 *  4) 只含 URL / title / body，不含任何用户身份信息。
 */

import type { StoreDocument } from '../src/recall';
import { DAY_MS, type SeedEntry } from './seedData';

/** 伪随机（mulberry32）：同一 seed 永远同一序列，避免解密时露出随机抖动 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 诱饵 URL 池：大众生活 / 资讯 / 视频 / 购物，刻意避开真实种子里的技术站 */
const DECOY_SITES: ReadonlyArray<{ id: string; url: string; title: string; body: string }> = [
  {
    id: 'decoy-weather',
    url: 'https://www.weather.com.cn/',
    title: '中国天气网 - 天气预报',
    body: '天气 预报 温度 空气质量 降雨 台风 生活指数 全国城市',
  },
  {
    id: 'decoy-news',
    url: 'https://news.sina.com.cn/',
    title: '新浪新闻 - 随时掌握天下事',
    body: '新闻 热点 社会 国际 财经 体育 娱乐 今日头条',
  },
  {
    id: 'decoy-video',
    url: 'https://www.iqiyi.com/',
    title: '爱奇艺 - 在线视频',
    body: '视频 电影 电视剧 综艺 动漫 纪录片 会员 播放',
  },
  {
    id: 'decoy-shop',
    url: 'https://www.taobao.com/',
    title: '淘宝网 - 淘！我喜欢',
    body: '购物 商品 优惠 包邮 评价 店铺 购物车 订单',
  },
  {
    id: 'decoy-map',
    url: 'https://map.amap.com/',
    title: '高德地图 - 出行导航',
    body: '地图 导航 公交 地铁 驾车 路线 周边 地点 搜索',
  },
  {
    id: 'decoy-music',
    url: 'https://music.163.com/',
    title: '网易云音乐',
    body: '音乐 歌单 歌手 专辑 推荐 评论 播放 下载',
  },
  {
    id: 'decoy-food',
    url: 'https://www.meituan.com/',
    title: '美团 - 吃喝玩乐',
    body: '外卖 美食 餐厅 团购 电影 酒店 旅游 优惠',
  },
  {
    id: 'decoy-sports',
    url: 'https://sports.qq.com/',
    title: '腾讯体育 - 赛事直播',
    body: '体育 足球 篮球 NBA 中超 赛事 直播 比分 新闻',
  },
  {
    id: 'decoy-book',
    url: 'https://book.douban.com/',
    title: '豆瓣读书',
    body: '图书 书评 评分 作者 出版社 小说 文学 阅读',
  },
  {
    id: 'decoy-health',
    url: 'https://www.dxy.cn/',
    title: '丁香园 - 医疗健康',
    body: '健康 医学 疾病 用药 医生 科普 症状 治疗',
  },
  {
    id: 'decoy-train',
    url: 'https://www.12306.cn/',
    title: '中国铁路12306',
    body: '火车票 高铁 购票 车次 余票 出发 到达 订票',
  },
  {
    id: 'decoy-bank',
    url: 'https://www.icbc.com.cn/',
    title: '中国工商银行',
    body: '银行 账户 转账 理财 存款 信用卡 网点 登录',
  },
];

/** 固定 seed：源码里写死，保证每次启动生成完全一致的假浏览画像 */
const DECOY_SEED = 0x9e3779b9;

/**
 * 生成诱饵条目。visits / daysAgo 由固定 seed 推出：
 * 看起来像真人浏览节奏（有常用站、有偶尔点开站），但永不随用户真实行为变化。
 */
export function buildDecoyEntries(now = Date.now()): SeedEntry[] {
  const rand = mulberry32(DECOY_SEED);
  return DECOY_SITES.map((site, i) => ({
    ...site,
    // 前几个站访问多、时间近；后面的站访问少、时间远，模拟真实的长尾分布
    visits: 1 + Math.floor(rand() * (i < 4 ? 26 : 9)),
    daysAgo: Math.floor(rand() * (i < 4 ? 6 : 45)),
  }));
}

export function decoyToStore(now = Date.now()): StoreDocument[] {
  return buildDecoyEntries(now).map((e) => ({
    id: e.id,
    url: e.url,
    title: e.title,
    body: e.body,
    visits: e.visits,
    lastVisit: now - e.daysAgo * DAY_MS,
  }));
}

export function decoyToMemory(now = Date.now()) {
  return buildDecoyEntries(now).map((e) => ({
    id: e.id,
    url: e.url,
    title: e.title,
    visits: e.visits,
    lastVisitMs: now - e.daysAgo * DAY_MS,
  }));
}
