/**
 * 流媒体整片拷贝的纯计算层（HLS / DASH / MSE 分片）。
 *
 * 这里只做「解析清单、聚类分片、决定合并方式」的纯函数，不做网络请求、不碰文件、
 * 不启动 ffmpeg —— 网络与进程由主进程注入，保证本文件可直接被 selftest 覆盖。
 *
 * 覆盖两类真实站点：
 *   - HLS：m3u8 master → variant → #EXTINF 分片（TS 或 fMP4 + #EXT-X-MAP）
 *   - DASH / MSE：页面没有清单，只有一串 m4s 请求（B 站 playurl 就是这种），
 *     按 URL 归一化分组后把 init segment + media segments 顺序拼成整文件。
 */
// ---------------------------------------------------------------------------
// 一、URL 与形态判定
// ---------------------------------------------------------------------------

export function resolveUrl(raw, base) {
  const s = String(raw || "").trim();
  if (!s || /^(?:javascript|data|blob):/i.test(s)) return "";
  try {
    return new URL(s, base).href;
  } catch {
    return "";
  }
}

export function isHttpUrl(u) {
  return typeof u === "string" && /^https?:\/\//i.test(u);
}

/**
 * 响应 Content-Type 是否是一个视频体（用于无扩展名地址嗅探）。
 *
 * 真实故障（2026-11-21 抖音）：抖音 / YouTube / 很多 CDN 的媒体 URL 路径不带
 * .mp4/.m4s 扩展名（形如 /video/tos/xxx、/videoplayback、/aweme/v1/play/），
 * 仅靠 URL 路径判定的 maybeRecordMedia 会整批漏掉，导致候选面板显示
 * 「未检测到视频地址」。响应头里的 Content-Type 才是可靠信号。
 *
 * 只认视频与 HLS/DASH 清单；audio/* 刻意不算（音频轨由分片组聚合处理，
 * 单独列出来只会污染候选列表）。application/octet-stream 一律不算——
 * 它也可能是字体、下载文件或 API 二进制，误报会往候选里塞垃圾。
 */
export function isVideoContentType(contentType) {
  const ct = String(contentType || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (!ct) return false;
  if (ct.startsWith("video/")) return true;
  return (
    ct === "application/vnd.apple.mpegurl" ||
    ct === "application/mpegurl" ||
    ct === "application/x-mpegurl" ||
    ct === "application/dash+xml"
  );
}

export function isPlaylistUrl(u) {
  return /\.(?:m3u8|mpd)(?:[?#]|$)/i.test(String(u || ""));
}

/**
 * 取 URL 的「路径部分」—— 第一个 ? 或 # 之前的内容。
 * 分片扩展名 / 序号必须落在路径里，否则 B 站 / 抖音的埋点上报地址
 * （例如 data.bilibili.com/log/web?...|https://...xxx.m4s?e=...）会把 query 里
 * 内嵌的 .m4s 误判成真实分片，导致「整片拷贝」去下载一个根本不是媒体的地址。
 */
function pathOnly(u) {
  return String(u || "")
    .split("#")[0]
    .split("?")[0];
}

const MEDIA_EXT = /\.(?:mp4|webm|mov|m4v|mkv|avi|flv|ogv|m3u8|mpd|m4s|m4f|ts)$/i;

/** 媒体文件：扩展名必须落在 URL 路径里（不能是 query 内嵌） */
export function isMediaFile(u) {
  return MEDIA_EXT.test(pathOnly(u));
}

/**
 * 分片 URL：路径里带媒体扩展名，或路径里带 seg/chunk 数字序号（B 站 / 抖音常见无扩展名分片）。
 * 清单（m3u8 / mpd）虽被 isMediaFile 收录（候选列表要展示它），但绝不是「分片」：
 * 旧版把它们聚进分片组后，整片拷贝会把 N 份清单文本拼接成一个打不开的 .mp4。
 */
export function isSegmentUrl(u) {
  const s = pathOnly(u);
  if (/\.(?:m3u8|mpd)$/i.test(s)) return false;
  return isMediaFile(u) || /\/(?:seg|segment|chunk|part|fr)[-_/]?\d+(?:[?#._-]|$)/i.test(s);
}

/**
 * 清单解析出来的条目是否是可拼接的视频分片（图片序列 / 字幕 / 网页都不算）
 *
 * 真实故障（2026-11-22 · rerege.tattoo 商品视频）：
 * 站点把 **MPEG-TS 分片伪装成 `.jpg`**——清单里 240 条分片全是 `i0.jpg … i239.jpg`，
 * 但每个文件的字节都是标准 TS（188 字节包同步字节 0x47，长度整除 188，含 H.264 + AAC）。
 * 只按扩展名判断会把它们整批当成图片剔掉，用户看到「该 HLS 清单只有图片 / 清单 / 字幕」。
 *
 * 扩展名只是表象，**字节才是唯一可靠真相**，所以这里不靠 URL 单方面否定：
 * 图片类扩展名（jpg/png/webp…）改为「待验证」，由调用方下载首片后用
 * `classifyMediaBuffer` 复核；确认是 TS / fMP4 的照样放行。
 * 字幕 / 清单 / 网页 / 样式这些扩展名没有伪装成视频分片的动机，继续直接排除。
 */
const NON_MEDIA_SEGMENT_EXT =
  /\.(?:html?|json|js|css|txt|xml|vtt|srt|ass|m3u8|mpd)$/i;
/** 图片类扩展名：可能是真图片，也可能是被伪装成图片的 TS / fMP4 分片，需要字节复核 */
const IMAGE_LIKE_SEGMENT_EXT = /\.(?:jpe?g|png|gif|webp|avif|bmp|svg)$/i;

/**
 * 该扩展名是否「疑似伪装」——即：路径像图片，但内容可能是视频分片。
 * 判定为 true 的条目在下载阶段由 `classifyMediaBuffer` 决定去留。
 */
export function isDisguisedSegmentCandidate(u) {
  const s = pathOnly(u);
  if (!isHttpUrl(u) || !s) return false;
  return IMAGE_LIKE_SEGMENT_EXT.test(s);
}

/**
 * 清单解析出来的条目是否是可拼接的视频分片。
 *
 * - 字幕 / 清单 / 网页 / 样式类扩展名：直接排除（没有伪装动机）。
 * - 图片类扩展名：不排除，交给字节复核（伪装成 .jpg 的 TS 分片要能进来）。
 * - 其余（视频扩展名 / 无扩展名）：放行。
 */
export function isMediaSegmentUrl(u) {
  const s = pathOnly(u);
  if (!isHttpUrl(u) || !s) return false;
  if (NON_MEDIA_SEGMENT_EXT.test(s)) return false;
  return true;
}

/**
 * 严格判据：地址**确定**是可拼接的视频分片（不依赖字节复核）。
 *
 * 与 `isMediaSegmentUrl` 的差别：图片类扩展名（.jpg/.png/…）在这里算「不确定」，
 * 不算可用。候选面板用它过滤「假分片组」——如果把图片序列组放进来，它会顶着
 * 「★ 完整视频（推荐）」出现，用户点了才在下载阶段被探测拦下，白等一轮。
 * 伪装成图片的 TS 分片走的是**清单**路径，不经过候选分组，因此不受影响。
 */
export function isStrictlyMediaSegmentUrl(u) {
  const s = pathOnly(u);
  if (!isHttpUrl(u) || !s) return false;
  if (NON_MEDIA_SEGMENT_EXT.test(s)) return false;
  if (IMAGE_LIKE_SEGMENT_EXT.test(s)) return false;
  return true;
}

/**
 * 一个分片组值不值得作为候选：至少得有一条真正可拼接的视频分片地址。
 *
 * 真实故障：部分影视站用「图片序列 / 加密清单」伪装成流媒体，分片 URL 形如
 * `.../seg-1.jpg`，`isSegmentUrl` 的序号正则会把它们聚成一个 6 片的「fMP4 分片组」。
 * 候选面板把它标成「★ 完整视频（推荐）」，用户点「整片拷贝」后才会被
 * `onlyMediaSegments` 剔空并报错——白等一轮，而且原因藏在别的面板里。
 * 在候选生成阶段就剔掉这种组，用户根本不会选到它。
 *
 * 注意这里用严格判据：图片类扩展名需要字节复核才能定性，候选阶段一律不算可用。
 */
export function hasUsableMediaSegment(urls) {
  const list = Array.isArray(urls) ? urls : [];
  return list.some((raw) => {
    const u = typeof raw === "string" ? raw : String(raw?.url || "");
    return isStrictlyMediaSegmentUrl(u);
  });
}

/**
 * 按响应体文件头分类，返回：
 *   ts / fmp4 / webm / playlist / html / json / image / empty / unknown
 * 「unknown」表示无法识别（可能是加密分片或私有封装），不代表一定非法；
 * 明确识别为清单 / 网页 / 图片的一律不能当视频字节写盘。
 */
export function classifyMediaBuffer(buffer) {
  const b = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (!b.length) return "empty";
  if (b.length >= 189 && b[0] === 0x47 && b[188] === 0x47) return "ts";
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "webm";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image";
  const head = b.subarray(0, 96).toString("latin1");
  if (/(?:ftyp|moof|styp|sidx|mdat)/.test(head.slice(0, 64))) return "fmp4";
  if (/^\s*#EXTM3U/i.test(head) || /^\s*(?:<\?xml|<MPD)/i.test(head)) return "playlist";
  if (/^\s*(?:<!DOCTYPE|<html|<body)/i.test(head)) return "html";
  if (/^\s*[{[]/.test(head)) return "json";
  if (/^(?:GIF8|RIFF|\x89PNG)/.test(head)) return "image";
  return "unknown";
}

const NON_MEDIA_BODY = new Set(["playlist", "html", "json", "image", "empty"]);
/** 是否允许作为视频字节落盘（unknown 放行，兼容私有封装与本地 fixture） */
export function isSafeMediaBuffer(buffer) {
  return !NON_MEDIA_BODY.has(classifyMediaBuffer(buffer));
}

export function mediaBodyLabel(kind) {
  return (
    {
      playlist: "HLS / DASH 清单文本",
      html: "网页或错误页",
      json: "接口返回的 JSON",
      image: "图片数据",
      empty: "空响应",
    }[kind] || "非视频数据"
  );
}

/** 归一化成分组键：把路径里的数字序号抹掉，查询串去掉 */
export function segmentGroupKey(u) {
  try {
    const x = new URL(String(u));
    return x.host + x.pathname.replace(/\d+/g, "#");
  } catch {
    return String(u || "").replace(/\d+/g, "#");
  }
}

export function segmentKind(u) {
  return /\.ts(?:\?|$)/i.test(String(u || "")) ? "ts" : "fmp4";
}

// ---------------------------------------------------------------------------
// 二、HLS 清单解析
// ---------------------------------------------------------------------------

function tagAttr(line, name) {
  const m = new RegExp(name + '\\s*=\\s*"?([^",\\s]+)"?', "i").exec(String(line || ""));
  return m ? m[1] : "";
}

/**
 * 解析 m3u8，返回：
 *   { kind, variants, audioVariants, segments, init, encrypted, aes128, drm, mediaSequence }
 * segments[i] = { url, init, key, iv, method, sequence, duration }
 * 标准 METHOD=AES-128 会带上密钥信息供主进程解密；SAMPLE-AES / 未知方法标成 drm，
 * 由主进程明确拒绝（需要许可证与 CDM，不在本工具范围内）。
 */
export function parseHls(text, baseUrl) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const variants = [];
  const audioVariants = [];
  const segments = [];
  let pendingVariant = null;
  let init = "";
  let key = "";
  let iv = "";
  let keyMethod = "";
  let mediaSequence = 0;
  let seqCounter = 0;
  let duration = 0;
  let initFromMap = "";

  for (const line of lines) {
    if (line.startsWith("#EXT-X-STREAM-INF")) {
      pendingVariant = {
        url: "",
        bandwidth: Number(tagAttr(line, "BANDWIDTH")) || 0,
        resolution: tagAttr(line, "RESOLUTION"),
      };
      continue;
    }
    // 必须先于 #EXT-X-MEDIA：后者是 startsWith 前缀匹配，会吞掉 MEDIA-SEQUENCE 行。
    if (line.startsWith("#EXT-X-MEDIA-SEQUENCE")) {
      mediaSequence = Number(String(line).split(":")[1]) || 0;
      seqCounter = mediaSequence;
      continue;
    }
    if (line.startsWith("#EXT-X-MEDIA")) {
      const uri = tagAttr(line, "URI");
      if (uri && /TYPE=AUDIO/i.test(line)) {
        audioVariants.push({ url: resolveUrl(uri, baseUrl), bandwidth: 0 });
      }
      continue;
    }
    if (line.startsWith("#EXT-X-MAP")) {
      init = resolveUrl(tagAttr(line, "URI"), baseUrl);
      initFromMap = init;
      continue;
    }
    if (line.startsWith("#EXT-X-KEY")) {
      const method = tagAttr(line, "METHOD").toUpperCase();
      // METHOD=NONE 表示后续分片不加密；密钥轮换时后续分片会用新的 KEY / IV。
      if (!method || method === "NONE") {
        keyMethod = "";
        key = "";
        iv = "";
      } else {
        keyMethod = method;
        key = resolveUrl(tagAttr(line, "URI"), baseUrl);
        iv = tagAttr(line, "IV");
      }
      continue;
    }
    if (line.startsWith("#EXTINF")) {
      duration = Number(String(line).split(":")[1]) || 0;
      continue;
    }
    if (line.startsWith("#")) continue;

    const url = resolveUrl(line, baseUrl);
    if (!url) continue;
    if (pendingVariant) {
      pendingVariant.url = url;
      variants.push(pendingVariant);
      pendingVariant = null;
      continue;
    }
    segments.push({
      url,
      init,
      key,
      iv,
      method: keyMethod,
      sequence: seqCounter++,
      duration,
    });
  }

  const methods = segments.map((s) => s.method).filter(Boolean);
  return {
    kind: variants.length && !segments.length ? "master" : "media",
    variants: variants.sort((a, b) => b.bandwidth - a.bandwidth),
    audioVariants,
    segments,
    init: initFromMap,
    encrypted: methods.length > 0,
    aes128: methods.some((m) => m === "AES-128"),
    drm: methods.some((m) => m !== "AES-128"),
    mediaSequence,
  };
}

/** master playlist 选最高码率变体；音频轨单独返回，供 ffmpeg 合并 */
export function pickVariant(parsed) {
  return parsed?.variants?.[0]?.url || "";
}

// ---------------------------------------------------------------------------
// 三、DASH MPD 基础解析（SegmentTemplate / SegmentTimeline）
// ---------------------------------------------------------------------------

function parseAttrs(tag) {
  const out = {};
  for (const m of String(tag || "").matchAll(/([:\w-]+)\s*=\s*"([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

function expandTemplate(tpl, vars) {
  return String(tpl || "").replace(/\$(\w+)(%0\d+d)?\$/g, (_all, name, fmt) => {
    const value = vars[name] ?? "";
    if (!fmt || name !== "Number") return String(value);
    const width = Number(String(fmt).replace(/\D/g, "")) || 1;
    return String(value).padStart(width, "0");
  });
}

/**
 * 仅覆盖常见的 SegmentTemplate + SegmentTimeline 结构；
 * 没有时间线的直播 MPD 返回空 segments（交给 URL 嗅探分组兜底）。
 */
export function parseDash(text, baseUrl) {
  const xml = String(text || "");
  const baseTags = [...xml.matchAll(/<BaseURL>\s*([^<]+?)\s*<\/BaseURL>/g)].map((m) => m[1].trim());
  const base = baseTags.length ? resolveUrl(baseTags[0], baseUrl) : baseUrl;
  // 同时兼容成对标签与自闭合标签（MPD 里两种写法都很常见）
  const TPL_RE = /<SegmentTemplate\b([^>]*?)(?:\/>|>([\s\S]*?)<\/SegmentTemplate>)/g;
  const globalTemplate = [...xml.matchAll(TPL_RE)][0];
  const reps = [];
  const re = /<Representation\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Representation>)/g;
  for (const m of xml.matchAll(re)) {
    const attrs = parseAttrs(m[1]);
    const body = m[2] || "";
    const local = [...body.matchAll(TPL_RE)][0];
    const chosen = local || globalTemplate;
    if (!chosen) continue;
    const t = parseAttrs(chosen[1]);
    const timeline = chosen[2] || "";
    const vars = {
      RepresentationID: attrs.id || "",
      Bandwidth: attrs.bandwidth || "",
    };
    const initUrl = t.initialization
      ? resolveUrl(expandTemplate(t.initialization, vars), base)
      : "";
    const startNumber = Number(t.startNumber || 1);
    const segments = [];
    const sTags = [...timeline.matchAll(/<S\b([^>]*)\/?>/g)];
    if (sTags.length) {
      let n = startNumber;
      for (const s of sTags) {
        const a = parseAttrs(s[1]);
        const repeat = Math.max(0, Number(a.r || 0));
        for (let i = 0; i <= repeat && segments.length < 3000; i++) {
          segments.push({
            url: resolveUrl(expandTemplate(t.media, { ...vars, Number: n, Time: a.t || n }), base),
            init: initUrl,
            duration: Number(a.d || 0),
          });
          n += 1;
        }
      }
    } else if (t.duration) {
      // 无 SegmentTimeline 时只能推有限片数，避免无限生成；实际以嗅探到的请求为准
      for (let n = startNumber; n < startNumber + 10 && segments.length < 3000; n++) {
        segments.push({
          url: resolveUrl(expandTemplate(t.media, { ...vars, Number: n, Time: n }), base),
          init: initUrl,
          duration: Number(t.duration) / (Number(t.timescale || 1) || 1),
        });
      }
    }
    reps.push({
      id: attrs.id || "",
      mimeType: attrs.mimeType || "",
      bandwidth: Number(attrs.bandwidth || 0),
      init: initUrl,
      segments,
    });
  }
  return { kind: "dash", representations: reps, base };
}

// ---------------------------------------------------------------------------
// 四、分片分组与合并计划
// ---------------------------------------------------------------------------

/** 取文件名主体里最后一个数字作为分片序号（排除 m4s / mp4 扩展名里的数字） */
export function segmentIndex(u) {
  try {
    const p = new URL(String(u)).pathname;
    const file = p.slice(p.lastIndexOf("/") + 1).replace(/\.[a-z0-9]{1,5}$/i, "");
    const parts = [...file.matchAll(/(\d+)/g)];
    return parts.length ? Number(parts[parts.length - 1][1]) : 0;
  } catch {
    return 0;
  }
}

function dirOf(u) {
  try {
    const p = new URL(u).pathname;
    return p.slice(0, p.lastIndexOf("/"));
  } catch {
    return "";
  }
}

/** 把 webRequest 观察到的分片 URL 聚成「同一轨」的组（B 站 DASH 无 mpd 的兜底） */
export function groupSegmentUrls(list) {
  const all = (Array.isArray(list) ? list : [])
    .map((raw) => String(typeof raw === "string" ? raw : raw?.url || ""))
    .filter(isHttpUrl);
  const map = new Map();
  for (const url of all) {
    // 双保险：清单 URL 只能出现在「候选清单」里，绝不能混进分片组
    if (!isSegmentUrl(url) || isPlaylistUrl(pathOnly(url))) continue;
    const key = segmentGroupKey(url);
    if (!map.has(key)) {
      let host = "";
      try {
        host = new URL(url).host;
      } catch {
        /* 忽略 */
      }
      map.set(key, { key, kind: segmentKind(url), host, urls: [] });
    }
    const group = map.get(key);
    if (!group.urls.includes(url)) group.urls.push(url);
  }
  // fMP4 必须带 init segment（moov），否则拼接出来的文件没有索引、无法播放。
  // init URL 的文件名模板与 media 分片不同，单独成组；按同 host + 同目录归属到分片组。
  const inits = all.filter((u) => /init/i.test(u));
  const groups = [...map.values()].sort((a, b) => b.urls.length - a.urls.length);
  for (const g of groups) {
    if (g.urls.some((u) => /init/i.test(u))) continue;
    const idx = inits.findIndex((u) => {
      try {
        return new URL(u).host === g.host && dirOf(u) === dirOf(g.urls[0]);
      } catch {
        return false;
      }
    });
    if (idx >= 0) {
      const init = inits.splice(idx, 1)[0];
      if (!g.urls.includes(init)) g.urls.unshift(init);
    }
  }
  // 观察顺序是「最新在前」且分片并发到达，必须按分片序号重排，否则整文件顺序错乱。
  const orderKey = (u) => (/init/i.test(u) ? -1 : segmentIndex(u));
  for (const g of groups) {
    g.urls.sort((a, b) => orderKey(a) - orderKey(b) || a.localeCompare(b));
  }
  return groups;
}

/** TS 用 188 字节同步包判定；fMP4 用 box 头判定；都不像时退回 URL 扩展名 */
export function detectSegmentKind(buffer, url) {
  const b = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (b.length >= 189 && b[0] === 0x47 && b[188] === 0x47) return "ts";
  const head = b.subarray(0, 64).toString("latin1");
  if (/(?:ftyp|moof|styp|sidx)/.test(head)) return "fmp4";
  return segmentKind(url);
}

/** fMP4 的 init segment 只能拼一次；其余 media segments 按观察顺序拼接 */
export function orderSegments(urls, initUrl = "") {
  const out = [];
  const seen = new Set();
  const add = (u) => {
    if (!isHttpUrl(u) || seen.has(u)) return;
    seen.add(u);
    out.push(u);
  };
  if (initUrl) add(initUrl);
  for (const u of urls) add(u);
  return out;
}

/** ffmpeg concat demuxer 的清单文本（路径里的单引号按 ffmpeg 规则转义） */
export function concatListText(paths) {
  return paths.map((p) => `file '${String(p).replace(/'/g, "'\\''")}'`).join("\n") + "\n";
}

export function ffmpegConcatArgs(listPath, outPath) {
  return [
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    listPath,
    "-c",
    "copy",
    "-movflags",
    "+faststart",
    outPath,
  ];
}

/**
 * 单轨 TS / fMP4 转封装成 mp4。
 *
 * `reencodeAudio=true` 时音频重新编码：用于修 **ADTS 边界错位**。
 * 真实故障（2026-11-22 · rerege.tattoo 商品视频）：站点把 TS 分片伪装成 .jpg，
 * 而分片切点落在 AAC 音频帧中间，直接 `-c copy` 会报
 * 「Error parsing ADTS frame header」，转封装失败。重新编码音频能重建帧边界，
 * 视频轨仍走 copy（画质无损、速度快）。
 */
export function ffmpegRemuxArgs(inPath, outPath, reencodeAudio = false) {
  const args = ["-y", "-i", inPath];
  if (reencodeAudio) args.push("-c:v", "copy", "-c:a", "aac");
  else args.push("-c", "copy");
  args.push("-movflags", "+faststart", outPath);
  return args;
}

/** 视频轨 + 音频轨（B 站 DASH 分离）合成单个 mp4 */
export function ffmpegMuxArgs(videoPath, audioPath, outPath) {
  return [
    "-y",
    "-i",
    videoPath,
    "-i",
    audioPath,
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    "-c",
    "copy",
    "-movflags",
    "+faststart",
    outPath,
  ];
}

/** 输出文件名：标题清洗 + 时间戳，避免覆盖已有文件 */
export function safeStreamName(title, ext, now = Date.now()) {
  const clean =
    String(title || "video")
      .replace(/[\\/:*?"<>|\r\n\t]/g, "_")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60) || "video";
  const d = new Date(now);
  const p = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `${clean}-${stamp}.${String(ext || "mp4").replace(/^\./, "")}`;
}
