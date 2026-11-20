/**
 * B 站 playurl 清单接口（整片拷贝的权威来源）。
 *
 * 关键事实（实测 api.bilibili.com）：
 *   - dash.video[].baseUrl / audio[].baseUrl 是「单个完整文件」，不是某个分片。
 *     文件以标准 ftyp + moov 开头，并带 SegmentBase（initialization / index_range），
 *     整段媒体就在这一个文件里。文件名的尾号（如 …-100110.m4s）只是 token，
 *     不是分片序号，且 CDN 签名绑定整条 URL —— 不能靠「改序号 + 复用签名」拼整片。
 *   - 因此「接 playurl 清单」= 直接把每个画质的 baseUrl 当作完整文件下载，
 *     必要时用 backupUrl 回退，再用 ffmpeg 把视频轨 + 音轨合成单个 mp4。
 *   - 这比「嗅探边播边拉的分片」可靠得多：长视频 / 8K 视频也能拿到完整文件。
 *
 * 本文件只做「解析 + 计算」，网络与落盘由主进程注入（http 接口可 mock），
 * 保证能被 selftest 直接覆盖。
 */

import { createHash } from "node:crypto";

// WBI 混排表（B 站固定 58 位置换）
const MIXIN_POS = [
  39, 37, 33, 29, 8, 44, 26, 46, 35, 50, 15, 48, 12, 40, 54, 45, 52, 47, 13, 36, 10, 22, 50, 28, 24,
  34, 16, 42, 21, 3, 9, 46, 27, 18, 6, 38, 11, 51, 43, 2, 32, 49, 23, 5, 20, 41, 1, 14, 25, 30, 17,
  4, 31, 19, 53, 7,
];

/** 由 img_key + sub_key 生成 32 位 mixin key（取前 32 个字符） */
export function getMixinKey(imgKey = "", subKey = "") {
  const s = String(imgKey) + String(subKey);
  let out = "";
  for (const p of MIXIN_POS) out += s[p] || "";
  return out.slice(0, 32);
}

/**
 * WBI 签名：返回带 w_rid / wts 的参数对象与拼好的 query 串。
 * 签名串 = 排序后的「key=编码值&」拼接（含末尾 &）+ mixinKey，再 md5。
 */
export function wbiSign(params, imgKey, subKey) {
  const mixin = getMixinKey(imgKey, subKey);
  const wts = Math.floor(Number(params.wts ?? Date.now()) / 1000);
  const p = { ...params, wts };
  const keys = Object.keys(p)
    .filter((k) => k !== "w_rid" && !["", undefined, null].includes(p[k]))
    .sort();
  let q = "";
  for (const k of keys) q += `${k}=${encodeURIComponent(String(p[k]))}&`;
  const w_rid = createHash("md5")
    .update(q + mixin)
    .digest("hex");
  q += `w_rid=${w_rid}`;
  return { params: { ...p, w_rid }, query: q };
}

// ---------------------------------------------------------------------------
// 一、页面 → 视频引用（bvid / aid / cid / ep_id）
// ---------------------------------------------------------------------------

/** 从页面 URL 解析 B 站视频引用；cid 通常还需 view 接口补全（普通视频） */
export function extractBiliRef(pageUrl) {
  const url = String(pageUrl || "");
  const out = { bvid: "", aid: "", cid: "", p: 1, epId: "", ssId: "", source: "" };
  const bv = /bilibili\.com\/video\/(BV[0-9A-Za-z]+)/i.exec(url);
  if (bv) {
    out.bvid = bv[1];
    out.source = "video";
  }
  const av = /bilibili\.com\/video\/av(\d+)/i.exec(url);
  if (av) {
    out.aid = av[1];
    out.source = "video";
  }
  const p = /[?&]p=(\d+)/.exec(url);
  if (p) out.p = Number(p[1]) || 1;
  const ep = /bilibili\.com\/(?:bangumi\/play|cheese\/play)\/(?:ep(\d+)|ss(\d+))/i.exec(url);
  if (ep) {
    if (ep[1]) {
      out.epId = ep[1];
      out.source = "pgc";
    } else if (ep[2]) {
      out.ssId = ep[2];
      out.source = "pgc";
    }
  }
  // 番剧分享链接也可能只带 ?ep_id=
  const epq = /[?&]ep_id=(\d+)/.exec(url);
  if (epq && !out.epId) {
    out.epId = epq[1];
    out.source = "pgc";
  }
  return out;
}

/** 判断某个页面地址是否可能是 B 站视频页（用于 UI 决定是否展示清单入口） */
export function isBiliVideoPage(pageUrl) {
  const url = String(pageUrl || "").toLowerCase();
  if (!/bilibili\.com/.test(url)) return false;
  return /\/(?:video|bangumi\/play|cheese\/play)\//.test(url);
}

// ---------------------------------------------------------------------------
// 二、WBI 密钥 + 接口调用（http 接口由主进程注入，可 mock）
// ---------------------------------------------------------------------------

/**
 * http 接口约定（主进程用 session.fetch 实现，测试用 mock）：
 *   await http.json(url, headers) -> 已解析的 JSON 对象
 *   await http.buffer(url, headers) -> Buffer（媒体文件）
 */
async function biliJson(http, url, headers = {}) {
  const data = await http.json(url, {
    Referer: "https://www.bilibili.com",
    Origin: "https://www.bilibili.com",
    ...headers,
  });
  return data;
}

/** 拉取 WBI 密钥（img_key / sub_key），缓存到外部由调用方管理 */
export async function fetchWbiKeys(http) {
  const data = await biliJson(http, "https://api.bilibili.com/x/web-interface/nav");
  const wbi = (data && data.data && data.data.wbi_img) || {};
  const imgKey = String(wbi.img_url || "")
    .split("/")
    .pop()
    .split(".")[0];
  const subKey = String(wbi.sub_url || "")
    .split("/")
    .pop()
    .split(".")[0];
  if (!imgKey || !subKey) throw new Error("无法获取 B 站 WBI 密钥（接口可能限流，请稍后重试）");
  return { imgKey, subKey };
}

/**
 * view 接口：普通视频由 bvid / aid 取 cid、标题、时长、分 P。
 * 返回 { cid, title, duration, pages }，cid 缺失时抛错。
 */
export async function biliGetView(http, ref) {
  // 番剧：view / pagelist 接口都不认 ep_id（实测 -400），只能走 season 接口
  if (ref.epId || ref.ssId) {
    const season = await biliGetPgcSeason(http, { epId: ref.epId, seasonId: ref.ssId });
    const { current } = pickPgcEpisode(season.episodes, ref.epId);
    if (!current) throw new Error(`番剧 season 接口里找不到 ep_id=${ref.epId}`);
    return {
      cid: current.cid,
      title: `${season.title} ${current.title}`.trim(),
      duration: (current.duration || 0) / 1000,
      pages: season.episodes.length,
    };
  }
  const p = {};
  if (ref.bvid) p.bvid = ref.bvid;
  else if (ref.aid) p.aid = ref.aid;
  else throw new Error("缺少 bvid / aid / ep_id，无法定位视频");
  const url =
    "https://api.bilibili.com/x/web-interface/view?" +
    Object.entries(p)
      .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
      .join("&");
  const data = await biliJson(http, url);
  if (data.code !== 0)
    throw new Error(`B 站 view 接口返回 ${data.code}：${data.message || "未知错误"}`);
  const d = data.data || {};
  let cid = Number(d.cid) || 0;
  const pages = Array.isArray(d.pages) ? d.pages : [];
  if (!cid && pages.length) cid = Number(pages[Math.min(ref.p - 1, pages.length - 1)]?.cid) || 0;
  return {
    cid,
    title: d.title || "",
    duration: Number(d.duration) || 0,
    pages: pages.length,
  };
}

/**
 * 番剧（PGC）剧集列表。
 *
 * 实测（scripts/probe-bili-pgc-auth.mjs）：
 *   - x/web-interface/view?ep_id=  → -400（view 接口不认 ep_id）
 *   - x/player/pagelist?ep_id=    → -400（同上）
 *   - pgc/view/web/season?ep_id=  → 0，且返回整季 episodes（本集的 bvid/cid/aid/badge/duration 都在里面）
 * 所以 PGC 的 ep_id 必须走 season 接口才拿得到 cid / bvid。
 */
export async function biliGetPgcSeason(http, { epId = "", seasonId = "" } = {}) {
  const q = epId
    ? `ep_id=${encodeURIComponent(String(epId))}`
    : `season_id=${encodeURIComponent(String(seasonId))}`;
  const data = await biliJson(http, `https://api.bilibili.com/pgc/view/web/season?${q}`);
  if (data.code !== 0) {
    throw new Error(`B 站番剧 season 接口返回 ${data.code}：${data.message || "未知错误"}`);
  }
  const result = data.result || data.data || {};
  return {
    seasonId: Number(result.season_id) || Number(seasonId) || 0,
    title: String(result.title || ""),
    episodes: (Array.isArray(result.episodes) ? result.episodes : []).map(normalizePgcEpisode),
  };
}

/** season 接口的 episode 字段归一化（duration 是毫秒） */
export function normalizePgcEpisode(e) {
  return {
    epId: String((e && e.id) || ""),
    title: String((e && e.title) || ""),
    bvid: String((e && e.bvid) || ""),
    cid: Number(e && e.cid) || 0,
    aid: Number(e && e.aid) || 0,
    duration: Number(e && e.duration) || 0,
    badge: String((e && e.badge) || ""),
  };
}

/**
 * 在剧集列表里定位「用户要的那一集」，并识别同名的正片。
 *
 * 实测：凡人修仙传第 199 集在季里有两条 title 都是 "199"——
 *   ep 4292443（50 秒，badge=预告）与 ep 3854823（1266 秒，badge=会员）。
 * 页面若停在预告上，用户要的显然是同名的正片，所以这里给出 mainAlt 建议。
 */
export function pickPgcEpisode(episodes, epId) {
  const list = Array.isArray(episodes) ? episodes : [];
  const current = list.find((e) => String(e.epId) === String(epId)) || null;
  if (!current) return { current: null, mainAlt: null, sameTitle: [] };
  const sameTitle = list.filter(
    (e) => String(e.title) === String(current.title) && String(e.epId) !== String(current.epId),
  );
  let mainAlt = null;
  for (const e of sameTitle) {
    if (!mainAlt || (e.duration || 0) > (mainAlt.duration || 0)) mainAlt = e;
  }
  // 当前条目短到像预告（< 2 分钟），而同名正片明显更长（≥ 5 分钟）→ 建议切正片
  const suggest =
    mainAlt &&
    (current.duration || 0) < 120000 &&
    (mainAlt.duration || 0) >= 300000 &&
    (mainAlt.duration || 0) >= (current.duration || 0) * 4
      ? mainAlt
      : null;
  return { current, mainAlt: suggest, sameTitle };
}

/**
 * playurl 接口。PGC（番剧）与 UGC（普通投稿）必须走**不同端点**：
 *   - PGC：pgc/player/web/playurl?ep_id=…   （返回体在 result）
 *     实测 x/player/wbi/playurl?ep_id= → -400「请求错误」；pgc 端点 → 0
 *   - UGC：x/player/wbi/playurl?bvid=…&cid=…（返回体在 data）
 *     实测 pgc 端点用在 UGC 上 → -404「啥都木有」
 */
export async function biliGetPlayurl(http, wbi, ref, { qn = 0, fnval = 16, fourk = 1 } = {}) {
  if (ref.epId) {
    const signed = wbiSign({ ep_id: ref.epId, qn, fnval, fourk }, wbi.imgKey, wbi.subKey);
    const data = await biliJson(
      http,
      "https://api.bilibili.com/pgc/player/web/playurl?" + signed.query,
    );
    if (data.code !== 0) throw biliPlayurlError(data, "pgc/player/web/playurl");
    return data;
  }
  const p = { qn, fnval, fourk };
  if (ref.bvid) {
    p.bvid = ref.bvid;
    p.cid = ref.cid;
  } else if (ref.aid) {
    p.aid = ref.aid;
    p.cid = ref.cid;
  } else if (ref.ssId) p.season_id = ref.ssId;
  else throw new Error("缺少视频标识，无法请求 playurl");
  const signed = wbiSign(p, wbi.imgKey, wbi.subKey);
  const data = await biliJson(
    http,
    "https://api.bilibili.com/x/player/wbi/playurl?" + signed.query,
  );
  if (data.code !== 0) throw biliPlayurlError(data, "x/player/wbi/playurl");
  return data;
}

/** 把 B 站的 code/message 转成人话 */
function biliPlayurlError(data, endpoint) {
  const code = data && data.code;
  const msg = (data && data.message) || "未知错误";
  const why =
    code === -404
      ? "（该内容需要登录 / 大会员，或仅限客户端播放）"
      : code === -412
        ? "（请求被限流，请稍后重试）"
        : code === -400
          ? "（参数不被该端点接受；番剧需用 pgc 端点）"
          : "";
  return new Error(`B 站 playurl(${endpoint}) 返回 ${code}：${msg}${why}`);
}

// ---------------------------------------------------------------------------
// 三、清单解析：dash.video/audio → 完整文件；durl → FLV 拼接
// ---------------------------------------------------------------------------

/**
 * 把 playurl 原始 JSON 解析成可下载的轨道列表。
 *   - dash：每条 video / audio 是一个「完整文件」（baseUrl + backupUrl[]），
 *     带回 SegmentBase（initialization / index_range）标记。
 *   - durl：FLV 直链（非 DASH），每条是一个分块，需顺序字节拼接。
 * 质量描述从 accept_quality / accept_description 对齐得到。
 */
export function parseDashFromPlayurl(json) {
  // PGC 端点返回体在 result，UGC 端点在 data
  const root = json || {};
  const data = root.result && typeof root.result === "object" ? root.result : root.data || {};
  const acceptQ = Array.isArray(data.accept_quality) ? data.accept_quality.map(Number) : [];
  const acceptD = Array.isArray(data.accept_description) ? data.accept_description : [];
  // 音轨 id 不在 accept_quality 里，单独给好看的说明
  const AUDIO_DESC = {
    30280: "高音质",
    30232: "中音质",
    30216: "低音质",
    30250: "杜比音效",
    30251: "杜比音效",
    303172: "Hi-Res",
    30215: "低音质",
  };
  const descOf = (id) => {
    const i = acceptQ.indexOf(Number(id));
    if (i >= 0 && acceptD[i]) return acceptD[i];
    if (AUDIO_DESC[Number(id)]) return AUDIO_DESC[Number(id)];
    return String(id);
  };

  const dash = data.dash;
  if (dash) {
    const mapTrack = (arr, kind) =>
      (Array.isArray(arr) ? arr : [])
        .filter((t) => t && (t.baseUrl || (Array.isArray(t.backupUrl) && t.backupUrl.length)))
        .map((t) => ({
          kind,
          id: Number(t.id) || 0,
          desc: descOf(t.id),
          bandwidth: Number(t.bandwidth) || 0,
          width: Number(t.width) || 0,
          height: Number(t.height) || 0,
          codecs: t.codecs || t.codecid || "",
          baseUrl: String(t.baseUrl || ""),
          backupUrl: Array.isArray(t.backupUrl) ? t.backupUrl.map(String) : [],
          segmentBase: t.SegmentBase || t.segment_base || null,
        }));
    const videoSorted = mapTrack(dash.video, "video").sort((a, b) => b.bandwidth - a.bandwidth);
    const audio = mapTrack(dash.audio, "audio").sort((a, b) => b.bandwidth - a.bandwidth);
    // 同一画质 id 可能有多条（不同编码 avc / hevc / av01），UI 只列一次，保留码率最高者。
    const byId = new Map();
    for (const t of videoSorted) {
      const cur = byId.get(t.id);
      if (!cur || t.bandwidth > cur.bandwidth) byId.set(t.id, t);
    }
    const video = [...byId.values()].sort((a, b) => b.bandwidth - a.bandwidth);
    return {
      type: "dash",
      duration: Number(dash.duration) || 0,
      video,
      audio,
      preview: Number(data.is_preview) === 1,
    };
  }

  if (Array.isArray(data.durl) && data.durl.length) {
    const streams = data.durl.map((d) => ({
      url: String(d.url || ""),
      backupUrl: Array.isArray(d.backup_url) ? d.backup_url.map(String) : [],
      size: Number(d.size) || 0,
      length: Number(d.length) || 0,
    }));
    // 大会员内容未登录时，接口只给一段 durl（试看片段），且是 .mp4 直链；
    // 老代码把所有 durl 当 FLV 拼接，这里按扩展名区分，避免存出 .flv 却其实是 mp4。
    const isMp4 = /\.mp4(\?|$)/i.test(streams[0].url);
    const single = streams.length === 1;
    const dashDur = Number(data.dash && data.dash.duration) || 0;
    // timelength 是「媒体总时长」；durl.length 才是「这一段实际多长」。
    // 大会员试看时两者差很大（实测 1266s 总长 vs 180s 实际片段），必须分开报。
    const clipSec = (streams[0].length || 0) / 1000;
    const totalSec = (Number(data.timelength) || 0) / 1000 || clipSec || dashDur;
    return {
      type: single && isMp4 ? "mp4" : "flv",
      duration: totalSec,
      clipDuration: clipSec,
      streams,
      preview:
        Number(data.is_preview) === 1 || (clipSec > 0 && totalSec > 0 && clipSec < totalSec * 0.6),
    };
  }

  throw new Error("playurl 返回既无 dash 也无 durl，无法解析（可能是版权 / 地区限制）");
}

/** 按画质 id 选轨；不指定则取该类型里码率最高的一条 */
export function pickQuality(list, qn) {
  if (!Array.isArray(list) || !list.length) return null;
  if (qn) {
    const hit = list.find((t) => t.id === Number(qn));
    if (hit) return hit;
  }
  return [...list].sort((a, b) => b.bandwidth - a.bandwidth)[0];
}

/**
 * 整条封装：给 ref，拉清单 → 解析。
 * 返回 { type, duration, video, audio, title }（dash）或 { type:'flv'/'mp4', streams, duration }。
 *
 * PGC（番剧）与 UGC（普通投稿）走完全不同的两条链路，别混用：
 *   PGC：pgc/view/web/season（补 cid/bvid）→ pgc/player/web/playurl?ep_id=
 *   UGC：x/web-interface/view（补 cid）  → x/player/wbi/playurl?bvid=&cid=
 */
export async function buildBiliManifest(http, wbi, ref) {
  if (ref.epId || ref.ssId) return await buildPgcManifest(http, wbi, ref);
  let title = "";
  let viewRef = ref;
  if (!ref.cid) {
    const view = await biliGetView(http, ref);
    viewRef = { ...ref, cid: view.cid };
    title = view.title;
  }
  const json = await biliGetPlayurl(http, wbi, viewRef, { fnval: 16, fourk: 1 });
  const parsed = parseDashFromPlayurl(json);
  if (parsed.type === "dash") {
    parsed.title = title || (json.data && json.data.title) || "";
  }
  return parsed;
}

/**
 * 番剧（PGC）清单。
 *
 * 1) season 接口按 ep_id 拿到整季列表 → 定位本集（顺带识别同名正片）
 * 2) pgc/player/web/playurl?ep_id= 拿播放地址
 * 3) 大会员内容未登录时接口只给 is_preview 的 durl 试看片段 → 给出明确提示
 */
export async function buildPgcManifest(http, wbi, ref) {
  const season = await biliGetPgcSeason(http, { epId: ref.epId, seasonId: ref.ssId });
  const { current, mainAlt } = pickPgcEpisode(season.episodes, ref.epId);
  const epId = current ? current.epId : ref.epId;
  const json = await biliGetPlayurl(http, wbi, { epId, ssId: ref.ssId }, { fnval: 16, fourk: 1 });
  const parsed = parseDashFromPlayurl(json);
  parsed.title = (current && current.title) || season.title || "";
  parsed.seasonTitle = season.title;
  parsed.episode = current
    ? {
        epId: current.epId,
        title: current.title,
        badge: current.badge,
        duration: (current.duration || 0) / 1000,
      }
    : null;
  parsed.mainAlt = mainAlt
    ? {
        epId: mainAlt.epId,
        title: mainAlt.title,
        badge: mainAlt.badge,
        duration: (mainAlt.duration || 0) / 1000,
      }
    : null;
  parsed.notice = pgcNotice(parsed, current);
  return parsed;
}

/** 会员 / 试看 / 地区限制等情况的提示文案 */
function pgcNotice(parsed, episode) {
  const full = episode ? (episode.duration || 0) / 1000 : 0;
  // 实际能下载到的长度：dash 就是全片；durl 取 clipDuration（试看时远小于全片）
  const clip = parsed.clipDuration > 0 ? parsed.clipDuration : Number(parsed.duration) || 0;
  const badge = episode && episode.badge ? episode.badge : "";
  if (parsed.preview || (full > 0 && clip > 0 && clip < full * 0.6)) {
    return (
      `该集为${badge || "受限"}内容，未登录 B 站只返回 ${Math.round(clip)} 秒试看片段` +
      `（完整 ${Math.round(full)} 秒）；在迷你浏览器里登录 B 站账号后重试可得完整版。`
    );
  }
  if (badge === "预告") {
    return "当前是「预告」片段；季内同名正片更长，可改选正片。";
  }
  if (badge === "会员" && full > 0 && clip > 0 && clip < full * 0.6) {
    return `该集为大会员内容，当前只返回 ${Math.round(clip)} 秒（完整 ${Math.round(full)} 秒）。`;
  }
  return "";
}
