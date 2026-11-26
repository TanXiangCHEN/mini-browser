#!/usr/bin/env node
/**
 * 资源拷贝工具 · 纯函数自检（node electron/grabber/selftest.mjs）
 *
 * 覆盖内容脚本里的地址解析逻辑：srcset、原图改写、文件名、候选排序与协议白名单。
 * 不启动 Electron、不发起网络请求；拖放 / 下载链路的端到端验证走 app:check。
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";

const HERE = dirname(fileURLToPath(import.meta.url));
const requireCjs = createRequire(join(HERE, "content-preload.cjs"));
const g = requireCjs("./content-preload.cjs");
const s = await import("./stream.mjs");

let passed = 0;
/** 异步用例的待办队列：全部跑完后才打印结论 */
const pending = [];
function check(name, fn) {
  const r = fn();
  // 异步用例（返回 Promise）要等它跑完再计数，否则断言失败会被漏掉。
  if (r && typeof r.then === "function") {
    pending.push(
      r.then(
        () => {
          passed += 1;
          console.log(`  ok  ${name}`);
        },
        (e) => {
          console.error(`  FAIL ${name} · ${e?.message ?? e}`);
          throw e;
        },
      ),
    );
    return;
  }
  passed += 1;
  console.log(`  ok  ${name}`);
}

console.log("[grabber] 纯函数自检");

check("clampDockPos：按栏自身尺寸钳制，页面很高也能拖到任意位置", () => {
  // 视口 1250x900、卡片 322x160：可拖范围 x[4,924] / y[4,736]
  assert.deepEqual(g.clampDockPos(500, 400, 1250, 900, 322, 160), { x: 500, y: 400 });
  assert.deepEqual(g.clampDockPos(-50, -20, 1250, 900, 322, 160), { x: 4, y: 4 });
  assert.deepEqual(g.clampDockPos(9999, 9999, 1250, 900, 322, 160), { x: 924, y: 736 });
  // 页面高度远大于视口时，用的是栏高 h 而非页面高——否则 y 会被钳死在顶部
  assert.deepEqual(g.clampDockPos(100, 700, 1250, 900, 322, 160), { x: 100, y: 700 });
  // 脏数据（NaN / Infinity）退化为 0 → 钳到边界，不产生 NaN 定位
  assert.deepEqual(g.clampDockPos(NaN, Infinity, 1250, 900, 322, 160), { x: 4, y: 4 });
  // 视口比栏还小时不会得到负边界（Math.max(4, ...) 兜底）
  assert.deepEqual(g.clampDockPos(50, 50, 200, 100, 322, 160), { x: 4, y: 4 });
});

check("协议白名单：只放行 http(s)", () => {
  assert.equal(g.isHttpUrl("https://a.com/x.jpg"), true);
  assert.equal(g.isHttpUrl("http://127.0.0.1:8080/a.png"), true);
  assert.equal(g.isHttpUrl("file:///C:/a.jpg"), false);
  assert.equal(g.isHttpUrl("javascript:alert(1)"), false);
  assert.equal(g.isHttpUrl("blob:https://a.com/123"), false);
});

check("absUrl：相对地址补全 + 危险协议拒绝", () => {
  assert.equal(g.absUrl("/img/a.jpg", "https://a.com/p/1"), "https://a.com/img/a.jpg");
  assert.equal(g.absUrl("//cdn.a.com/b.png", "https://a.com/p/1"), "https://cdn.a.com/b.png");
  assert.equal(g.absUrl("javascript:alert(1)", "https://a.com"), "");
  assert.equal(g.absUrl("data:image/png;base64,AAAA", "https://a.com"), "");
  assert.equal(g.absUrl("blob:https://a.com/x", "https://a.com"), "");
});

check("parseSrcset：w / x / 无描述符 / data URL 内嵌逗号", () => {
  const list = g.parseSrcset("a.jpg 300w, b.jpg 1200w, c.jpg 2x");
  assert.equal(list.length, 3);
  assert.deepEqual(list[1], { url: "b.jpg", width: 1200, unit: "w" });
  assert.deepEqual(list[2], { url: "c.jpg", width: 2, unit: "x" });
  const withData = g.parseSrcset("data:image/png;base64,AA,BB 1x, https://a.com/b.jpg 2x");
  assert.equal(withData.length, 2);
  assert.ok(withData[0].url.startsWith("data:image/png;base64,AA,BB"));
  assert.equal(withData[1].url, "https://a.com/b.jpg");
});

check("bestSrcset：取最大候选，x 描述符按 DPR 折算", () => {
  assert.equal(g.bestSrcset("a.jpg 300w, b.jpg 1200w, c.jpg 800w", 1), "b.jpg");
  assert.equal(g.bestSrcset("a.jpg 1x, b.jpg 2x", 1), "b.jpg");
  assert.equal(g.bestSrcset("", 2), "");
});

check("filenameFromUrl：扩展名 / 解码 / 非法字符 / 补扩展", () => {
  assert.equal(g.filenameFromUrl("https://x.com/p/photo.jpg?w=300", "image"), "photo.jpg");
  assert.equal(g.filenameFromUrl("https://x.com/p/a%20b.webp", "image"), "a b.webp");
  assert.equal(g.filenameFromUrl("https://x.com/p/abc", "image"), "abc.jpg");
  assert.equal(g.filenameFromUrl("https://x.com/p/clip", "video"), "clip.mp4");
  assert.equal(g.filenameFromUrl("https://x.com/p/a:b*c.png", "image"), "a_b_c.png");
});

check("originalFromThumbnail：去掉缩放查询参数", () => {
  assert.equal(
    g.originalFromThumbnail("https://cdn.x.com/p/a.jpg?x-oss-process=image/resize,w_300&foo=1"),
    "https://cdn.x.com/p/a.jpg?foo=1",
  );
  assert.equal(g.originalFromThumbnail("https://cdn.x.com/p/a.jpg?foo=1"), "");
});

check("originalFromThumbnail：OSS @样式 / 尺寸后缀 / 路径缩放段", () => {
  assert.equal(
    g.originalFromThumbnail("https://cdn.x.com/p/a.jpg@300w_300h_1l.jpg"),
    "https://cdn.x.com/p/a.jpg",
  );
  assert.equal(
    g.originalFromThumbnail("https://cdn.x.com/p/a_640x480.jpg"),
    "https://cdn.x.com/p/a.jpg",
  );
  assert.equal(g.originalFromThumbnail("https://cdn.x.com/thumb/a.png"), "https://cdn.x.com/a.png");
});

check("rankCandidates：按可信度排序、去重、过滤非 http、改写候选排后", () => {
  const out = g.rankCandidates([
    { url: "https://x.com/thumb.jpg?w=300", kind: "image", label: "当前显示", rank: 40 },
    { url: "https://x.com/orig.jpg", kind: "image", label: "原图属性", rank: 10 },
    { url: "javascript:alert(1)", kind: "image", label: "恶意", rank: 1 },
    { url: "https://x.com/orig.jpg", kind: "image", label: "重复", rank: 12 },
  ]);
  assert.equal(out[0].url, "https://x.com/orig.jpg");
  assert.equal(out[1].url, "https://x.com/thumb.jpg?w=300");
  assert.equal(out[2].url, "https://x.com/thumb.jpg"); // 去掉 w 参数的「尝试原图」
  assert.equal(out.length, 3);
  assert.ok(out.every((x) => g.isHttpUrl(x.url)));
});

check("媒体类型判定", () => {
  assert.equal(g.looksLikeImage("https://x.com/a.webp?x=1"), true);
  assert.equal(g.looksLikeVideo("https://x.com/a.mp4?token=1"), true);
  assert.equal(g.isPlaylist("https://x.com/a.m3u8?token=1"), true);
  assert.equal(g.looksLikeVideo("https://x.com/a.m3u8"), false);
});

check("isVideoContentType：无扩展名视频靠响应头识别（抖音 / YouTube）", () => {
  // 抖音 /video/tos/... 与 YouTube /videoplayback 路径无扩展名，只能靠 Content-Type
  assert.equal(s.isVideoContentType("video/mp4"), true);
  assert.equal(s.isVideoContentType("video/mp4; codecs=avc1"), true);
  assert.equal(s.isVideoContentType("VIDEO/WEBM"), true);
  assert.equal(s.isVideoContentType("video/mp2t"), true);
  assert.equal(s.isVideoContentType("application/vnd.apple.mpegurl"), true);
  assert.equal(s.isVideoContentType("application/dash+xml"), true);
  // 明确排除项，避免往候选里塞垃圾
  assert.equal(s.isVideoContentType("application/octet-stream"), false);
  assert.equal(s.isVideoContentType("audio/mp4"), false);
  assert.equal(s.isVideoContentType("text/html"), false);
  assert.equal(s.isVideoContentType("application/json"), false);
  assert.equal(s.isVideoContentType(""), false);
  assert.equal(s.isVideoContentType(undefined), false);
});

console.log("[grabber] 流媒体整片（stream.mjs）自检");

check("HLS 媒体清单：相对地址 / EXT-X-MAP / 分片顺序", () => {
  const m3u8 = [
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    "#EXT-X-TARGETDURATION:4",
    '#EXT-X-MAP:URI="init.mp4"',
    "#EXTINF:4.0",
    "seg1.m4s",
    "#EXTINF:4.0",
    "seg2.m4s",
    "#EXTINF:2.0",
    "/abs/seg3.m4s?token=abc",
    "#EXT-X-ENDLIST",
  ].join("\n");
  const r = s.parseHls(m3u8, "https://cdn.test/hls/index.m3u8");
  assert.equal(r.kind, "media");
  assert.equal(r.segments.length, 3);
  assert.equal(r.init, "https://cdn.test/hls/init.mp4");
  assert.equal(r.segments[0].url, "https://cdn.test/hls/seg1.m4s");
  assert.equal(r.segments[2].url, "https://cdn.test/abs/seg3.m4s?token=abc");
  assert.ok(r.segments.every((x) => x.init === r.init));
  assert.equal(r.encrypted, false);
});

check("HLS master：选最高码率变体", () => {
  const master = [
    "#EXTM3U",
    "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360",
    "low/index.m3u8",
    "#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080",
    "high/index.m3u8",
  ].join("\n");
  const r = s.parseHls(master, "https://cdn.test/master.m3u8");
  assert.equal(r.kind, "master");
  assert.equal(r.variants.length, 2);
  assert.equal(s.pickVariant(r), "https://cdn.test/high/index.m3u8");
});

check("HLS 加密分片只做标记，不静默当成可拼接", () => {
  const r = s.parseHls(
    [
      "#EXTM3U",
      '#EXT-X-KEY:METHOD=AES-128,URI="key.key",IV=0x01',
      "#EXTINF:4",
      "seg1.ts",
      "#EXT-X-ENDLIST",
    ].join("\n"),
    "https://cdn.test/a.m3u8",
  );
  assert.equal(r.encrypted, true);
  assert.equal(r.segments[0].key, "https://cdn.test/key.key");
});

check("DASH SegmentTemplate + SegmentTimeline 展开", () => {
  const mpd = `<?xml version="1.0"?><MPD><Period>
    <BaseURL>https://cdn.test/dash/</BaseURL>
    <AdaptationSet mimeType="video/mp4">
      <SegmentTemplate timescale="1000" initialization="$RepresentationID$/init.mp4"
        media="$RepresentationID$/seg-$Number%05d$.m4s" startNumber="1">
        <SegmentTimeline><S t="0" d="4000" r="1"/><S d="2000"/></SegmentTimeline>
      </SegmentTemplate>
      <Representation id="v1" bandwidth="2000000"/>
    </AdaptationSet></Period></MPD>`;
  const r = s.parseDash(mpd, "https://cdn.test/manifest.mpd");
  assert.equal(r.representations.length, 1);
  const rep = r.representations[0];
  assert.equal(rep.init, "https://cdn.test/dash/v1/init.mp4");
  assert.equal(rep.segments.length, 3);
  assert.equal(rep.segments[0].url, "https://cdn.test/dash/v1/seg-00001.m4s");
  assert.equal(rep.segments[2].url, "https://cdn.test/dash/v1/seg-00003.m4s");
});

check("分片 URL 聚类：同轨聚合、并发乱序也按序号重排", () => {
  const urls = [
    "https://cdn.test/v/seg-3.m4s?x=3",
    "https://cdn.test/v/init.mp4",
    "https://cdn.test/v/seg-1.m4s?x=1",
    "https://cdn.test/v/seg-2.m4s?x=2",
    "https://cdn.test/a/audio-1.m4s",
    "https://cdn.test/page.html",
    "javascript:alert(1)",
  ];
  const groups = s.groupSegmentUrls(urls);
  const v = groups.find((x) => x.key.includes("/v/") && x.urls.length > 2);
  assert.ok(v, "未聚合出视频分片组");
  assert.deepEqual(
    v.urls.map((u) => new URL(u).pathname.split("/").pop()),
    ["init.mp4", "seg-1.m4s", "seg-2.m4s", "seg-3.m4s"],
  );
  assert.equal(v.kind, "fmp4");
  assert.ok(groups.every((x) => !x.key.includes("page.html")));
  assert.equal(s.segmentIndex("https://cdn.test/v/seg-12.m4s"), 12);
  // 两位数分片不能按字典序排在 seg-2 前面
  const many = s.groupSegmentUrls([
    "https://cdn.test/v/seg-2.m4s",
    "https://cdn.test/v/seg-10.m4s",
    "https://cdn.test/v/seg-1.m4s",
    "https://cdn.test/v/seg-12.m4s",
  ]);
  assert.deepEqual(
    many[0].urls.map((u) => new URL(u).pathname.split("/").pop()),
    ["seg-1.m4s", "seg-2.m4s", "seg-10.m4s", "seg-12.m4s"],
  );
});

check("埋点上报地址不能误判成媒体分片（B 站 data.bilibili.com/log/web）", () => {
  // 真实失败样本：data.bilibili.com/log/web 的 query 里内嵌了一个 .m4s 上报参数，
  // 旧实现用整条 URL 做扩展名匹配，会把这条非媒体地址误判成真实分片并下载失败。
  const logBeacon =
    "https://data.bilibili.com/log/web?00111117945647201521794564719537|Default:Ugc:0|4.10.12|" +
    "cdnTime|{%22val%22:2}|632087d7e1e6f99f3dc042930eba2aec|||115039843391823|31745182818|1|0|" +
    "4|3|2|4|120|0|https://cn-bj-cc-03-03.bilivideo.com/upgcxcode/18/28/31745182818/31745182818-1-30121.m4s?e=ig8eux";
  const realSeg =
    "https://cn-bj-cc-03-03.bilivideo.com/upgcxcode/18/28/31745182818/31745182818-1-30121.m4s?e=ig8eux";
  assert.equal(s.isMediaFile(logBeacon), false, "埋点地址不应被识别为媒体文件");
  assert.equal(s.isSegmentUrl(logBeacon), false, "埋点地址不应被识别为分片");
  assert.equal(s.isMediaFile(realSeg), true, "真实 m4s 必须仍是媒体文件");
  // 聚类时埋点地址必须彻底消失，只剩真实分片组
  const groups = s.groupSegmentUrls([logBeacon, realSeg, realSeg.replace("30121", "30122")]);
  assert.equal(groups.length, 1, "只能聚出一个真实分片组");
  assert.equal(groups[0].host, "cn-bj-cc-03-03.bilivideo.com");
  assert.equal(groups[0].urls.length, 2);
});

check("TS / fMP4 判定与 init 去重", () => {
  const ts = Buffer.alloc(376, 0);
  ts[0] = 0x47;
  ts[188] = 0x47;
  const fmp4 = Buffer.concat([Buffer.from("000000186674797069736f6d", "hex"), Buffer.alloc(40)]);
  assert.equal(s.detectSegmentKind(ts, "https://x/a.m4s"), "ts");
  assert.equal(s.detectSegmentKind(fmp4, "https://x/a.ts"), "fmp4");
  assert.equal(s.detectSegmentKind(Buffer.from("plain"), "https://x/a.ts"), "ts");
  assert.deepEqual(
    s.orderSegments(
      ["https://x/1.m4s", "https://x/init.mp4", "https://x/1.m4s"],
      "https://x/init.mp4",
    ),
    ["https://x/init.mp4", "https://x/1.m4s"],
  );
});

check("清单 / 图片序列不能混进分片组，也不能当视频字节落盘", () => {
  // 真实故障：某站 11 份 m3u8 被聚成「分片组」，整片拷贝把清单文本拼成 269 KB 的
  // 「视频质量不好.mp4」，Windows 媒体播放器报 0xC00D36C4。
  const pl = "https://cdn.test/hls/index.m3u8?token=abc";
  assert.equal(s.isMediaFile(pl), true, "清单仍要能被嗅探到（候选列表要展示它）");
  assert.equal(s.isSegmentUrl(pl), false, "但清单绝不能被当成可拼接的分片");
  assert.equal(s.isMediaSegmentUrl(pl), false);
  // 图片类扩展名现在改为「待字节复核」：真实站点会把 MPEG-TS 分片伪装成 .jpg，
  // 只看扩展名会把它们整批误杀。是否可用交由 classifyMediaBuffer 用字节定性。
  assert.equal(s.isMediaSegmentUrl("https://cdn.test/hls/frame00305.jpg"), true);
  // 严格判据（候选面板过滤假分片组用）仍然拒绝图片类扩展名，
  // 否则真图片序列组会顶着「★ 完整视频（推荐）」出现。
  assert.equal(s.isStrictlyMediaSegmentUrl("https://cdn.test/hls/frame00305.jpg"), false);
  assert.equal(s.isStrictlyMediaSegmentUrl("https://cdn.test/hls/seg1.ts"), true);
  assert.equal(s.isMediaSegmentUrl("https://cdn.test/hls/seg1.ts"), true);
  assert.equal(s.isMediaSegmentUrl("https://cdn.test/dash/seg-12.m4s"), true);
  // 字幕 / 清单 / 网页 / 样式没有伪装动机，两个判据都直接排除。
  for (const bad of [
    "https://cdn.test/hls/a.vtt",
    "https://cdn.test/hls/a.srt",
    "https://cdn.test/hls/a.m3u8",
    "https://cdn.test/hls/a.html",
    "https://cdn.test/hls/a.json",
  ]) {
    assert.equal(s.isMediaSegmentUrl(bad), false, bad);
    assert.equal(s.isStrictlyMediaSegmentUrl(bad), false, bad);
  }
  const playlists = Array.from({ length: 11 }, (_, i) => `https://cdn.test/hls/q${i}/index.m3u8`);
  assert.equal(s.groupSegmentUrls(playlists).length, 0, "11 份清单不能聚成候选分片组");

  const fakeMp4 = Buffer.from(
    Array.from(
      { length: 11 },
      () => "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:2,\nf001.jpg\n#EXT-X-ENDLIST\n",
    ).join(""),
  );
  assert.equal(s.classifyMediaBuffer(fakeMp4), "playlist");
  assert.equal(s.isSafeMediaBuffer(fakeMp4), false, "清单文本绝不允许写盘");
  assert.equal(s.classifyMediaBuffer(Buffer.from("<!doctype html><html>error</html>")), "html");
  assert.equal(s.isSafeMediaBuffer(Buffer.from('{"error":"forbidden"}')), false);
  assert.equal(s.isSafeMediaBuffer(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), false);
  const ts = Buffer.alloc(376);
  ts[0] = 0x47;
  ts[188] = 0x47;
  assert.equal(s.classifyMediaBuffer(ts), "ts");
  assert.equal(s.isSafeMediaBuffer(ts), true);
  assert.equal(
    s.isSafeMediaBuffer(Buffer.from("HLS-SEG-1\n")),
    true,
    "无法识别的私有封装 / 本地 fixture 文本仍放行，避免误伤",
  );
});

check("伪装成 .jpg 的 MPEG-TS 分片要按字节放行（rerege.tattoo 商品视频）", () => {
  // 真实故障（2026-11-22）：站点把 TS 分片伪装成 .jpg——
  // 清单 240 条全是 i0.jpg…i239.jpg，但每个文件都是标准 TS：
  // 188 字节包、0x47 同步字节、含 H.264 视频 + AAC 音频。
  // 只按扩展名判断会整批误杀，用户看到「该 HLS 清单只有图片 / 清单 / 字幕（共 240 条）」。
  const disguised = "https://cdnawsgoogle.456311.xyz/f3b15344879af740c802b64e36997aa3/i0.jpg";
  assert.equal(s.isMediaSegmentUrl(disguised), true, "伪装分片不能被扩展名直接否决");
  assert.equal(s.isDisguisedSegmentCandidate(disguised), true, "应被标记为待字节复核");
  assert.equal(s.isDisguisedSegmentCandidate("https://x.com/a.ts"), false);

  // 字节定性：188 字节对齐 + 首尾同步字节 → ts
  const realTs = Buffer.alloc(188 * 4);
  for (let p = 0; p < realTs.length; p += 188) {
    realTs[p] = 0x47;
    realTs[p + 188] = 0x47;
  }
  assert.equal(realTs.length % 188, 0);
  assert.equal(s.classifyMediaBuffer(realTs), "ts", "伪装分片的字节必须识别为 ts");
  assert.equal(s.isSafeMediaBuffer(realTs), true, "TS 字节允许落盘");
  assert.equal(s.detectSegmentKind(realTs, disguised), "ts", "输出扩展名应是 ts 而不是 jpg");

  // 真图片仍然是图片：字节复核会把它拦下，不会污染成品
  const realJpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    Buffer.alloc(200),
  ]);
  assert.equal(s.classifyMediaBuffer(realJpeg), "image");
  assert.equal(s.isSafeMediaBuffer(realJpeg), false, "真图片绝不能当视频字节落盘");
});

check("ffmpeg 清单 / 合并命令与输出文件名", () => {
  assert.equal(
    s.concatListText(["C:/a/1.ts", "C:/a/it's.ts"]),
    "file 'C:/a/1.ts'\nfile 'C:/a/it'\\''s.ts'\n",
  );
  assert.deepEqual(s.ffmpegConcatArgs("list.txt", "out.mp4").slice(0, 6), [
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
  ]);
  assert.ok(s.ffmpegMuxArgs("v.mp4", "a.m4a", "out.mp4").includes("-c"));
  assert.match(
    s.safeStreamName("a:b/c*? 标题", "mp4", Date.UTC(2026, 10, 13, 3, 4, 5)),
    /^a_b_c_.*标题-\d{8}-\d{6}\.mp4$/,
  );
});

// ---------------------------------------------------------------------------
// B 站 playurl 清单（新增）
// ---------------------------------------------------------------------------
const b = await import("./bilibili.mjs");
const { createHash } = await import("node:crypto");

check("extractBiliRef：BV / av / 分 P / 番剧 ep / ss 解析", () => {
  assert.deepEqual(b.extractBiliRef("https://www.bilibili.com/video/BV1GJ411x7h7"), {
    bvid: "BV1GJ411x7h7",
    aid: "",
    cid: "",
    p: 1,
    epId: "",
    ssId: "",
    source: "video",
  });
  assert.equal(b.extractBiliRef("https://www.bilibili.com/video/BV1GJ411x7h7?p=3").p, 3);
  assert.equal(b.extractBiliRef("https://www.bilibili.com/video/av170001").aid, "170001");
  const ep = b.extractBiliRef("https://www.bilibili.com/bangumi/play/ep123456");
  assert.equal(ep.epId, "123456");
  assert.equal(ep.source, "pgc");
  const ss = b.extractBiliRef("https://www.bilibili.com/bangumi/play/ss654321");
  assert.equal(ss.ssId, "654321");
  assert.equal(b.extractBiliRef("https://www.bilibili.com/").source, "");
});

check("isBiliVideoPage：仅视频 / 番剧 / 课程页为真", () => {
  assert.equal(b.isBiliVideoPage("https://www.bilibili.com/video/BV1xx"), true);
  assert.equal(b.isBiliVideoPage("https://www.bilibili.com/bangumi/play/ep1"), true);
  assert.equal(b.isBiliVideoPage("https://www.bilibili.com/cheese/play/ss1"), true);
  assert.equal(b.isBiliVideoPage("https://www.bilibili.com/"), false);
  assert.equal(b.isBiliVideoPage("https://search.bilibili.com/"), false);
  assert.equal(b.isBiliVideoPage("https://example.com/video/x"), false);
});

check("getMixinKey：长度 32 且确定", () => {
  const k = b.getMixinKey("7cd084941338484dae1cd71ab7900599", "248ec9699e1d772940c960f4e0ac9e47");
  assert.equal(k.length, 32);
  assert.equal(
    b.getMixinKey("a".repeat(32), "b".repeat(32)),
    b.getMixinKey("a".repeat(32), "b".repeat(32)),
  );
});

check("wbiSign：w_rid 是 32 位 hex 且等于 md5(排序参数& + mixin)", () => {
  const keys = {
    imgKey: "7cd084941338484dae1cd71ab7900599",
    subKey: "248ec9699e1d772940c960f4e0ac9e47",
  };
  const r = b.wbiSign(
    { bvid: "BV1GJ411x7h7", cid: 137649199, qn: 64, fnval: 16, fourk: 1 },
    keys.imgKey,
    keys.subKey,
  );
  assert.match(r.params.w_rid, /^[0-9a-f]{32}$/);
  // 用测试内独立计算的 md5 复核签名（非循环依赖：从 query 反推）
  const mixin = b.getMixinKey(keys.imgKey, keys.subKey);
  const entries = Object.entries(r.params)
    .filter(([k]) => k !== "w_rid")
    .sort((a, z) => (a[0] < z[0] ? -1 : 1));
  let q = "";
  for (const [k, v] of entries) q += `${k}=${encodeURIComponent(String(v))}&`;
  assert.equal(
    r.params.w_rid,
    createHash("md5")
      .update(q + mixin)
      .digest("hex"),
    "签名应等于 md5(排序参数& + mixin)",
  );
  assert.equal(r.params.wts > 0, true, "wts 应被填入");
  // 重复签名结果稳定
  const r2 = b.wbiSign(
    { bvid: "BV1GJ411x7h7", cid: 137649199, qn: 64, fnval: 16, fourk: 1 },
    keys.imgKey,
    keys.subKey,
  );
  assert.equal(r2.params.w_rid, r.params.w_rid, "相同入参签名应稳定");
});

check("parseDashFromPlayurl：解析 dash 为完整文件轨（含 SegmentBase 与画质说明）", () => {
  const json = {
    code: 0,
    data: {
      dash: {
        duration: 213,
        video: [
          {
            id: 80,
            baseUrl: "https://v.com/137649199_x-1-100110.m4s?e=1",
            backupUrl: ["https://vb.com/137649199_x-1-100110.m4s?e=1"],
            bandwidth: 218550,
            width: 1920,
            height: 1080,
            codecs: "avc",
            SegmentBase: { initialization: "0-1085", index_range: "1086-1633" },
          },
          {
            id: 64,
            baseUrl: "https://v.com/137649199_x-1-100111.m4s?e=1",
            backupUrl: [],
            bandwidth: 100000,
            width: 1280,
            height: 720,
            codecs: "avc",
            SegmentBase: null,
          },
        ],
        audio: [
          {
            id: 30280,
            baseUrl: "https://a.com/137649199_a-1-30232.m4s?e=1",
            backupUrl: [],
            bandwidth: 130000,
            codecs: "aac",
          },
        ],
      },
      accept_quality: [80, 64],
      accept_description: ["1080P 高清", "720P 高清"],
    },
  };
  const m = b.parseDashFromPlayurl(json);
  assert.equal(m.type, "dash");
  assert.equal(m.duration, 213);
  assert.equal(m.video.length, 2);
  assert.equal(m.video[0].id, 80, "视频应按码率降序排，最高画质在前");
  assert.equal(m.video[0].desc, "1080P 高清", "画质说明来自 accept_description");
  assert.equal(m.video[0].baseUrl, "https://v.com/137649199_x-1-100110.m4s?e=1");
  assert.equal(m.video[0].backupUrl.length, 1);
  assert.deepEqual(m.video[0].segmentBase, { initialization: "0-1085", index_range: "1086-1633" });
  assert.equal(m.audio[0].id, 30280);
  assert.equal(m.audio[0].desc, "高音质", "音轨说明来自内置映射");
});

check("parseDashFromPlayurl：FLV(durl) 回退", () => {
  const json = {
    code: 0,
    data: {
      timelength: 213000,
      durl: [
        {
          url: "https://f.com/1.flv?e=1",
          backup_url: ["https://f2.com/1.flv?e=1"],
          size: 100,
          length: 1000,
        },
      ],
    },
  };
  const m = b.parseDashFromPlayurl(json);
  assert.equal(m.type, "flv");
  assert.equal(m.streams.length, 1);
  assert.equal(m.streams[0].url, "https://f.com/1.flv?e=1");
});

check("parseDashFromPlayurl：既无 dash 也无 durl 抛错", () => {
  assert.throws(() => b.parseDashFromPlayurl({ code: 0, data: {} }), /dash|durl/);
});

check("parseDashFromPlayurl：同画质多编码去重（avc/hevc 同名只列一次）", () => {
  const json = {
    code: 0,
    data: {
      dash: {
        duration: 100,
        video: [
          {
            id: 80,
            baseUrl: "https://v/80a.m4s?e=1",
            backupUrl: [],
            bandwidth: 300000,
            SegmentBase: null,
          },
          {
            id: 80,
            baseUrl: "https://v/80h.m4s?e=1",
            backupUrl: [],
            bandwidth: 218550,
            SegmentBase: null,
          },
          {
            id: 64,
            baseUrl: "https://v/64.m4s?e=1",
            backupUrl: [],
            bandwidth: 100000,
            SegmentBase: null,
          },
        ],
        audio: [{ id: 30280, baseUrl: "https://a/1.m4s", backupUrl: [], bandwidth: 130000 }],
      },
      accept_quality: [80, 64],
      accept_description: ["1080P 高清", "720P 高清"],
    },
  };
  const m = b.parseDashFromPlayurl(json);
  assert.equal(m.video.length, 2, "id=80 的两条应合并为一条");
  const v80 = m.video.find((t) => t.id === 80);
  assert.equal(v80.bandwidth, 300000, "应保留码率更高的那条");
  assert.equal(v80.baseUrl, "https://v/80a.m4s?e=1");
});

check("pickQuality：按 qn 精确选 / 不指定取最高码率", () => {
  const list = [
    { id: 64, bandwidth: 100000 },
    { id: 80, bandwidth: 218550 },
    { id: 16, bandwidth: 30000 },
  ];
  assert.equal(b.pickQuality(list, 64).id, 64, "指定 qn=64 应选 64");
  assert.equal(b.pickQuality(list).id, 80, "不指定应取最高码率 80");
  assert.equal(b.pickQuality([], 80), null);
});

check("buildBiliManifest：view 补 cid → playurl → 解析（mock http 并校验 WBI 签名）", async () => {
  const http = {
    async json(url) {
      if (url.includes("web-interface/nav")) {
        return {
          code: 0,
          data: {
            wbi_img: {
              img_url: "https://i0.hdslb.com/wbi/KEY_IMG.png",
              sub_url: "https://i0.hdslb.com/wbi/KEY_SUB.png",
            },
          },
        };
      }
      if (url.includes("web-interface/view")) {
        return {
          code: 0,
          data: { cid: 137649199, title: "测试视频", duration: 213, pages: [{ cid: 137649199 }] },
        };
      }
      if (url.includes("wbi/playurl")) {
        // 独立复核 WBI 签名正确性（与 wbiSign 实现解耦）
        const q = new URL(url).searchParams;
        const mixin = b.getMixinKey("KEY_IMG", "KEY_SUB");
        const parts = [];
        for (const k of [...new Set([...q.keys()])].filter((k) => k !== "w_rid").sort()) {
          parts.push(`${k}=${encodeURIComponent(q.get(k))}`);
        }
        const expect = createHash("md5")
          .update(parts.join("&") + "&" + mixin)
          .digest("hex");
        assert.equal(q.get("w_rid"), expect, "playurl 请求的 WBI 签名应正确");
        assert.equal(q.get("cid"), "137649199", "playurl 必须带 view 补全的 cid");
        return {
          code: 0,
          data: {
            dash: {
              duration: 213,
              video: [
                {
                  id: 80,
                  baseUrl: "https://v/80.m4s?e=1",
                  backupUrl: [],
                  bandwidth: 200000,
                  width: 1920,
                  height: 1080,
                  SegmentBase: null,
                },
              ],
              audio: [
                { id: 30280, baseUrl: "https://a/30280.m4s?e=1", backupUrl: [], bandwidth: 130000 },
              ],
            },
            accept_quality: [80],
            accept_description: ["1080P 高清"],
            title: "服务端标题",
          },
        };
      }
      throw new Error("unexpected url " + url);
    },
    async buffer() {
      throw new Error("no buffer");
    },
  };
  const manifest = await b.buildBiliManifest(
    http,
    { imgKey: "KEY_IMG", subKey: "KEY_SUB" },
    { bvid: "BV1GJ411x7h7" },
  );
  assert.equal(manifest.type, "dash");
  assert.equal(manifest.title, "测试视频");
  assert.equal(manifest.video[0].id, 80);
  assert.equal(manifest.audio[0].id, 30280);
});

// ---------------------------------------------------------------------------
// B 站番剧（PGC）：ep_id 必须走 pgc 端点，走 x 端点一定 -400
// 依据：scripts/probe-bili-pgc-auth.mjs 的真实接口对照
// ---------------------------------------------------------------------------

check("extractBiliRef：?ep_id= 查询参数也认", () => {
  const r = b.extractBiliRef("https://www.bilibili.com/bangumi/play/ep123456");
  assert.equal(r.epId, "123456");
  assert.equal(r.source, "pgc");
});

check("normalizePgcEpisode：字段归一化（duration 是毫秒）", () => {
  const e = b.normalizePgcEpisode({
    id: 3854823,
    title: "199",
    bvid: "BV1Qh456aEnQ",
    cid: 43461312943,
    aid: 117,
    duration: 1265680,
    badge: "会员",
  });
  assert.equal(e.epId, "3854823");
  assert.equal(e.bvid, "BV1Qh456aEnQ");
  assert.equal(e.cid, 43461312943);
  assert.equal(e.duration, 1265680);
  assert.equal(e.badge, "会员");
});

check("pickPgcEpisode：同名「预告 vs 正片」时给出正片建议", () => {
  const eps = [
    b.normalizePgcEpisode({ id: 4292443, title: "199", duration: 50000, badge: "预告" }),
    b.normalizePgcEpisode({ id: 3854823, title: "199", duration: 1265680, badge: "会员" }),
    b.normalizePgcEpisode({ id: 733317, title: "2", duration: 1076000, badge: "限免" }),
  ];
  // 停在预告上 → 建议切正片
  const onPv = b.pickPgcEpisode(eps, "4292443");
  assert.equal(onPv.current.epId, "4292443");
  assert.equal(onPv.mainAlt.epId, "3854823");
  // 已经在正片上 → 不给建议
  const onMain = b.pickPgcEpisode(eps, "3854823");
  assert.equal(onMain.current.epId, "3854823");
  assert.equal(onMain.mainAlt, null);
  // 不同标题的集 → 不给建议
  assert.equal(b.pickPgcEpisode(eps, "733317").mainAlt, null);
  // 找不到 → current 为 null
  assert.equal(b.pickPgcEpisode(eps, "999").current, null);
});

check("biliGetPlayurl：番剧走 pgc 端点（x 端点对 ep_id 必 -400）", async () => {
  let hit = null;
  const http = {
    async json(url) {
      hit = url;
      return { code: 0, result: { dash: { duration: 100, video: [], audio: [] } } };
    },
  };
  await b.biliGetPlayurl(http, { imgKey: "KEY_IMG", subKey: "KEY_SUB" }, { epId: "3854823" });
  assert.ok(
    hit.startsWith("https://api.bilibili.com/pgc/player/web/playurl?"),
    "番剧必须用 pgc 端点：" + hit,
  );
  assert.ok(hit.includes("ep_id=3854823"));
  assert.ok(/w_rid=[0-9a-f]{32}/.test(hit), "必须带 WBI 签名");
});

check("biliGetPlayurl：番剧端点报错时给出可读原因", async () => {
  const http = {
    async json() {
      return { code: -404, message: "啥都木有" };
    },
  };
  await assert.rejects(
    () => b.biliGetPlayurl(http, { imgKey: "I", subKey: "S" }, { epId: "1" }),
    /大会员|客户端/,
  );
});

check("parseDashFromPlayurl：PGC 返回体在 result（不是 data）", () => {
  const parsed = b.parseDashFromPlayurl({
    code: 0,
    result: {
      dash: {
        duration: 1076,
        video: [
          {
            id: 32,
            baseUrl: "https://v/32.m4s",
            backupUrl: [],
            bandwidth: 400000,
            width: 852,
            height: 480,
          },
        ],
        audio: [],
      },
      accept_quality: [32, 16],
      accept_description: ["清晰 480P", "流畅 360P"],
    },
  });
  assert.equal(parsed.type, "dash");
  assert.equal(parsed.duration, 1076);
  assert.equal(parsed.video[0].desc, "清晰 480P");
});

check("parseDashFromPlayurl：durl 是单个 mp4 → type=mp4，并区分总时长与实际片段长度", () => {
  const parsed = b.parseDashFromPlayurl({
    code: 0,
    result: {
      is_preview: 1,
      timelength: 1265680, // 媒体总时长（毫秒）
      durl: [
        {
          url: "https://upos/x/43461312943-1-416.mp4?e=1",
          backup_url: [],
          size: 24872129,
          length: 180160,
        },
      ],
    },
  });
  assert.equal(parsed.type, "mp4", "mp4 直链不能再当 FLV 拼");
  assert.equal(Math.round(parsed.duration), 1266, "duration 应为媒体总时长");
  assert.equal(Math.round(parsed.clipDuration), 180, "clipDuration 应为这段实际长度");
  assert.equal(parsed.preview, true);
});

check("buildBiliManifest：番剧 ep → season 接口 → pgc playurl → 解析", async () => {
  const urls = [];
  const http = {
    async json(url) {
      urls.push(url);
      if (url.includes("/pgc/view/web/season")) {
        return {
          code: 0,
          result: {
            season_id: 28747,
            title: "凡人修仙传",
            episodes: [
              {
                id: 4292443,
                title: "199",
                bvid: "BV1anxi6dEqq",
                cid: 43187503935,
                aid: 1,
                duration: 50000,
                badge: "预告",
              },
              {
                id: 3854823,
                title: "199",
                bvid: "BV1Qh456aEnQ",
                cid: 43461312943,
                aid: 2,
                duration: 1265680,
                badge: "会员",
              },
            ],
          },
        };
      }
      if (url.includes("/pgc/player/web/playurl")) {
        return {
          code: 0,
          result: {
            dash: {
              duration: 50,
              video: [
                {
                  id: 32,
                  baseUrl: "https://v/32.m4s",
                  backupUrl: [],
                  bandwidth: 400000,
                  width: 852,
                  height: 480,
                },
              ],
              audio: [],
            },
            accept_quality: [32],
            accept_description: ["清晰 480P"],
          },
        };
      }
      throw new Error("unexpected url " + url);
    },
    async buffer() {
      throw new Error("no buffer");
    },
  };
  const manifest = await b.buildBiliManifest(
    http,
    { imgKey: "I", subKey: "S" },
    { epId: "4292443", source: "pgc" },
  );
  assert.ok(
    urls.some((u) => u.includes("pgc/view/web/season?ep_id=4292443")),
    "必须先走 season 接口补 cid/bvid",
  );
  assert.ok(
    urls.some((u) => u.startsWith("https://api.bilibili.com/pgc/player/web/playurl?")),
    "必须走 pgc playurl",
  );
  assert.ok(!urls.some((u) => u.includes("/x/player/wbi/playurl")), "番剧不能走 x 端点");
  assert.equal(manifest.type, "dash");
  assert.equal(manifest.seasonTitle, "凡人修仙传");
  assert.equal(manifest.episode.epId, "4292443");
  assert.equal(manifest.mainAlt.epId, "3854823", "预告页应识别出同名正片");
  assert.match(manifest.notice, /预告/);
});

check("buildBiliManifest：番剧大会员集未登录 → mp4 试看 + 明确提示", async () => {
  const http = {
    async json(url) {
      if (url.includes("/pgc/view/web/season")) {
        return {
          code: 0,
          result: {
            season_id: 28747,
            title: "凡人修仙传",
            episodes: [
              {
                id: 3854823,
                title: "199",
                bvid: "BV1Qh456aEnQ",
                cid: 43461312943,
                aid: 2,
                duration: 1265680,
                badge: "会员",
              },
            ],
          },
        };
      }
      return {
        code: 0,
        result: {
          is_preview: 1,
          timelength: 1265680,
          durl: [
            {
              url: "https://upos/x/43461312943-1-416.mp4",
              backup_url: [],
              size: 24872129,
              length: 180160,
            },
          ],
        },
      };
    },
    async buffer() {
      throw new Error("no buffer");
    },
  };
  const manifest = await b.buildBiliManifest(
    http,
    { imgKey: "I", subKey: "S" },
    { epId: "3854823", source: "pgc" },
  );
  assert.equal(manifest.type, "mp4");
  assert.equal(Math.round(manifest.clipDuration), 180);
  assert.match(manifest.notice, /180 秒/);
  assert.match(manifest.notice, /1266 秒/);
  assert.match(manifest.notice, /登录/);
});

// ---- protocol.mjs：minibrowser:// deep link 解析 ----
import { parseCaptureUrl, makeCaptureUrl, CAPTURE_PROTOCOL } from "./protocol.mjs";
check("parseCaptureUrl：合法 http(s) 目标放行", () => {
  const r = parseCaptureUrl(
    `minibrowser://capture?url=${encodeURIComponent("https://bilibili.com/video/BV1xx")}`,
  );
  assert.equal(r, "https://bilibili.com/video/BV1xx");
});
check("parseCaptureUrl：非 capture host 拒绝", () => {
  assert.equal(parseCaptureUrl("minibrowser://evil?url=https://x.com"), null);
});
check("parseCaptureUrl：javascript:/file:/data: 目标拒绝", () => {
  assert.equal(
    parseCaptureUrl(`minibrowser://capture?url=${encodeURIComponent("javascript:alert(1)")}`),
    null,
  );
  assert.equal(
    parseCaptureUrl(`minibrowser://capture?url=${encodeURIComponent("file:///C:/x")}`),
    null,
  );
  assert.equal(
    parseCaptureUrl(`minibrowser://capture?url=${encodeURIComponent("data:text/html,a")}`),
    null,
  );
});
check("parseCaptureUrl：无 url / 非协议 返回 null", () => {
  assert.equal(parseCaptureUrl("minibrowser://capture"), null);
  assert.equal(parseCaptureUrl("https://bilibili.com/"), null);
  assert.equal(parseCaptureUrl("not-a-url"), null);
});
check("makeCaptureUrl 与 parseCaptureUrl 互逆（http）", () => {
  const target = "https://www.douyin.com/video/7001";
  const link = makeCaptureUrl(target, { referer: "https://www.douyin.com/", title: "测试视频" });
  assert.equal(parseCaptureUrl(link), target);
});
check("CAPTURE_PROTOCOL 常量一致", () => {
  assert.equal(CAPTURE_PROTOCOL, "minibrowser");
});

// ---------------------------------------------------------------------------
// 网络层判定（netguard）：B 站媒体被 Chromium 拦时换 Node https 的依据
// ---------------------------------------------------------------------------
import {
  isMainProcessRequest,
  shouldFallbackToNode,
  progressNote,
  refererForChromium,
  raceWithHedge,
  noteChromiumFailure,
  noteChromiumSuccess,
  chromiumLooksUnreliable,
  chromiumCircuitOpen,
  resetChannelTrust,
  createHostGate,
  withHardTimeout,
  isEdgeBlackhole,
  nodeHttpsBufferWithRetry,
  noteChromiumLatency,
  chromiumMedianLatency,
  chromiumHedgeMs,
} from "./netguard.mjs";

check("isMainProcessRequest：undefined / null / 负数 / 0 都算主进程请求", () => {
  assert.equal(isMainProcessRequest(undefined), true);
  assert.equal(isMainProcessRequest(null), true);
  assert.equal(isMainProcessRequest(-1), true);
  assert.equal(isMainProcessRequest(0), true);
  assert.equal(isMainProcessRequest(7), false);
});

check("shouldFallbackToNode：拦截/连接重置/超时换通道（仅限 CDN 挂起，HTTP 错误不换）", () => {
  assert.equal(shouldFallbackToNode(new Error("net::ERR_BLOCKED_BY_CLIENT")), true);
  assert.equal(shouldFallbackToNode(new Error("net::ERR_CONNECTION_RESET")), true);
  assert.equal(shouldFallbackToNode(new Error("net::ERR_EMPTY_RESPONSE")), true);
  assert.equal(shouldFallbackToNode(new Error("The operation was aborted due to timeout")), true);
  assert.equal(shouldFallbackToNode(new Error("HTTP 403")), false);
});

check("progressNote：有总长给百分比，无总长只给已下载量", () => {
  assert.match(progressNote(524288, 1048576), /50%/);
  assert.match(progressNote(1048576, 0), /已下载 1\.0 MB/);
});

check("refererForChromium：跨源只留 origin、同源留完整 URL、https→http 降级不带", () => {
  const page = "https://www.rerege.tattoo/porn2c/video/1257182/";
  // 跨源（CDN 域名不同）→ 只留 origin，否则 Chromium 判 policy 违规直接取消请求
  assert.equal(
    refererForChromium(page, "https://cdnawsgoogle.456311.xyz/xxx/pl.m3u8"),
    "https://www.rerege.tattoo",
  );
  // 同源 → 完整 URL（Chromium 同源时也保留 path + query）
  assert.equal(
    refererForChromium(page, "https://www.rerege.tattoo/porn2c/video/1257182/other"),
    page,
  );
  // https 页面 → http 目标：降级，Chromium 重算结果为空，带任何 Referer 都会被取消
  assert.equal(refererForChromium(page, "http://www.rerege.tattoo/x"), "");
  // 目标地址不合法 / 页面地址不合法
  assert.equal(refererForChromium(page, "not-a-url"), page);
  assert.equal(refererForChromium("", "https://example.com/"), "");
  assert.equal(refererForChromium(undefined, undefined), "");
});

check("raceWithHedge：Chromium 命中就用它，且不会再发 Node 请求", async () => {
  let nodeCalls = 0;
  const r = await raceWithHedge({
    chromium: Promise.resolve("chromium-ok"),
    node: async () => {
      nodeCalls += 1;
      return "node-ok";
    },
    hedgeMs: 50,
  });
  assert.equal(r.v, "chromium-ok");
  assert.equal(r.from, "chromium");
  await new Promise((res) => setTimeout(res, 120));
  assert.equal(nodeCalls, 0, "Chromium 已经出结果时不该再拉起 Node");
});

check("raceWithHedge：Chromium 明确失败立刻换 Node，不等 hedge 延迟", async () => {
  let nodeCalls = 0;
  const t0 = Date.now();
  const r = await raceWithHedge({
    chromium: Promise.reject(new Error("net::ERR_BLOCKED_BY_CLIENT")),
    node: async () => {
      nodeCalls += 1;
      return "node-ok";
    },
    hedgeMs: 5000,
    retryOnChromiumError: (e) => shouldFallbackToNode(e),
  });
  assert.equal(r.v, "node-ok");
  assert.equal(r.from, "node");
  assert.equal(nodeCalls, 1);
  assert.ok(Date.now() - t0 < 1000, "不该等满 hedge 延迟");
});

check("raceWithHedge：Chromium 挂起时并行拉起 Node，谁先成功用谁", async () => {
  const r = await raceWithHedge({
    chromium: new Promise(() => {}), // 永远不返回（模拟 CDN 挂起）
    node: async () => "node-ok",
    hedgeMs: 30,
  });
  assert.equal(r.v, "node-ok");
  assert.equal(r.from, "node");
});

check("raceWithHedge：确定性 HTTP 错误不换通道，保留原始错误", async () => {
  let nodeCalls = 0;
  let thrown = null;
  try {
    await raceWithHedge({
      chromium: Promise.reject(new Error("HTTP 404")),
      node: async () => {
        nodeCalls += 1;
        return "node-ok";
      },
      hedgeMs: 20,
      retryOnChromiumError: (e) => shouldFallbackToNode(e),
    });
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown, "应抛出错误");
  assert.match(String(thrown.message), /HTTP 404/);
  assert.equal(nodeCalls, 0, "404 是确定性答案，不该白白发 Node 请求");
});

// --- 硬超时必须能换通道（2026-11-22 晚，hhls.jfly.xyz 全量验证时暴露）----------
// 真实故障：withHardTimeout 抛的是中文「Chromium 通道超时（20000ms）」，
// 而 shouldFallbackToNode 的正则只认英文 timeout → 硬超时**不换通道**，
// 结果 Chromium 单通道扛 20s、Node 一次都没派上用场，整片拷贝被拖死。
check("硬超时也能换 Node 通道（中文「超时」必须被识别为通道级故障）", async () => {
  const err = await withHardTimeout(new Promise(() => {}), 30, "Chromium 通道").then(
    () => null,
    (e) => e,
  );
  assert.ok(err, "应超时");
  assert.equal(err.hardTimeout, true, "硬超时错误必须带 hardTimeout 标记");
  assert.match(String(err.message), /超时/);
  assert.equal(shouldFallbackToNode(err), true, "硬超时必须判定为「值得换通道」");
  // 不带标记、只有中文文案时也要认（防止别处再抛裸的中文超时）
  assert.equal(shouldFallbackToNode(new Error("Chromium 通道超时（20000ms）")), true);
});

check("硬超时确实触发换通道：Chromium 硬超时后由 Node 接手", async () => {
  let nodeCalls = 0;
  const chromiumTask = withHardTimeout(new Promise(() => {}), 40, "Chromium 通道");
  chromiumTask.catch(() => {});
  const r = await raceWithHedge({
    chromium: chromiumTask,
    node: async () => {
      nodeCalls += 1;
      return "node-ok";
    },
    hedgeMs: 5000, // 保证不会靠 hedge 触发，必须靠「硬超时 → 换通道」这条路
    retryOnChromiumError: (e) => shouldFallbackToNode(e),
  });
  assert.equal(r.v, "node-ok");
  assert.equal(r.from, "node");
  assert.equal(nodeCalls, 1, "硬超时后 Node 通道必须被拉起一次");
});

check("两个通道都失败时合并报告错误（别只报 Chromium 一家）", async () => {
  // 实测（hhls.jfly.xyz 限流期间）：原实现只抛 Chromium 的错误，
  // 日志里满屏「Chromium 通道超时（20000ms）」，看起来像 Node 压根没参与，
  // 会把排查方向误导到「Chromium 网络服务坏了」。
  let thrown = null;
  try {
    await raceWithHedge({
      chromium: Promise.reject(new Error("Chromium 通道超时（20000ms）")),
      node: async () => {
        throw new Error("硬超时 15000ms");
      },
      hedgeMs: 10,
      retryOnChromiumError: (e) => shouldFallbackToNode(e),
    });
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown, "应抛出错误");
  assert.match(String(thrown.message), /Chromium 通道超时/, "要保留 Chromium 原始文案");
  assert.match(String(thrown.message), /Node 通道同样失败/, "要带上 Node 侧的失败原因");
});

check("确定性 HTTP 错误仍原样透传（不合并、不换通道）", async () => {
  let thrown = null;
  try {
    await raceWithHedge({
      chromium: Promise.reject(new Error("HTTP 404")),
      node: async () => {
        throw new Error("不该被调用");
      },
      hedgeMs: 10,
      retryOnChromiumError: (e) => shouldFallbackToNode(e),
    });
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown);
  assert.equal(String(thrown.message), "HTTP 404", "4xx 必须原样透传，不能被合并改写");
});

// --- CDN 边缘节点黑洞（实测 2026-11-22 晚，hhls.jfly.xyz）--------------------
// 同一 CDN 上：成功 2-7 秒返回，失败一律硬超时、拿不到任何响应头。
// 交替测「有/无 Origin」：1/5 vs 2/5 —— 与 Origin 无关，是被路由到坏边缘节点。
// Chromium 6/6 成功而 Node 0/6：Chromium 有 HTTP/2 连接复用与自身重试，
// Node 每次都是全新连接，撞坏节点的概率高得多。
check("边缘黑洞识别：快速失败算、满超时不算、确定性错误不算", () => {
  // 快速失败（连接层问题）→ 换连接有意义
  assert.equal(isEdgeBlackhole(new Error("read ECONNRESET")), true);
  assert.equal(isEdgeBlackhole(new Error("socket hang up")), true);
  assert.equal(isEdgeBlackhole(new Error("connect EAI_AGAIN")), true);
  // Chromium 的错误码是 ERR_XXX（下划线），Node 的是 EXXX（无下划线）—— 两种都要覆盖
  assert.equal(isEdgeBlackhole(new Error("net::ERR_CONNECTION_RESET")), true, "Chromium 连接重置");
  assert.equal(isEdgeBlackhole(new Error("net::ERR_CONNECTION_CLOSED")), true);
  assert.equal(
    isEdgeBlackhole(new Error("net::ERR_HTTP2_PING_FAILED")),
    true,
    "HTTP/2 连接被回收，换连接重试",
  );
  assert.equal(isEdgeBlackhole(new Error("net::ERR_EMPTY_RESPONSE")), true);
  // 满超时 → 是限流信号，不该重试（否则请求量翻倍、更限流）
  assert.equal(
    isEdgeBlackhole(new Error("下载超时（15000ms）")),
    false,
    "满超时是限流信号，交给退避处理",
  );
  assert.equal(isEdgeBlackhole(new Error("硬超时 30000ms")), false);
  assert.equal(isEdgeBlackhole(new Error("ETIMEDOUT")), false);
  // 确定性错误
  assert.equal(isEdgeBlackhole(new Error("HTTP 404")), false, "4xx 是确定性答案，重试没用");
  assert.equal(isEdgeBlackhole(new Error("HTTP 403")), false);
  assert.equal(isEdgeBlackhole(new Error("空响应")), false);
  assert.equal(isEdgeBlackhole(new Error("下载已取消")), false);
  assert.equal(isEdgeBlackhole(new Error("地址不合法")), false);
  assert.equal(
    isEdgeBlackhole(new Error("net::ERR_FAILED")),
    false,
    "ERR_FAILED 含义太宽泛，不自动重试",
  );
  assert.equal(isEdgeBlackhole(null), false);
});

// --- hedge 延迟按 Chromium 速度画像自适应（2026-11-22 晚实测）------------------
// 背景：hhls.jfly.xyz 上 Chromium 只要 5-23ms，Node 要 2-7 秒甚至挂死。
// 固定 1200ms 的 hedge 延迟会让每个分片都拉起一个 Node 请求，
// CDN 请求量直接翻倍 —— 这正是把站点打进限流的元凶。
check("速度画像：记录 Chromium 延迟并算出中位数", () => {
  resetChannelTrust();
  assert.equal(chromiumMedianLatency("fast.test"), -1, "没样本时返回 -1");
  noteChromiumLatency("fast.test", 10);
  noteChromiumLatency("fast.test", 20);
  noteChromiumLatency("fast.test", 30);
  assert.equal(chromiumMedianLatency("fast.test"), 20);
  // 慢样本（>3s，多半是限流期）不进画像，否则会把均值拉高
  noteChromiumLatency("fast.test", 9000);
  assert.equal(chromiumMedianLatency("fast.test"), 20, "慢样本不该污染画像");
});

check("hedge 自适应：Chromium 很快时放大延迟（少拉 Node），很慢时缩小延迟", () => {
  resetChannelTrust();
  // 没有样本 → 用「慢」那一档（宁等多等 Chromium，也别一开始就双倍请求量）
  assert.equal(chromiumHedgeMs("unknown.test", 1200, 8000, 300), 300);
  // Chromium 很快（5-23ms）→ 放大延迟，让它独自完成
  for (let i = 0; i < 5; i++) noteChromiumLatency("fast.test", 12);
  assert.equal(chromiumHedgeMs("fast.test", 1200, 8000, 300), 8000);
  // Chromium 慢（>1s）→ 缩小延迟，早点叫 Node 兜底
  for (let i = 0; i < 5; i++) noteChromiumLatency("slow.test", 2000);
  assert.equal(chromiumHedgeMs("slow.test", 1200, 8000, 300), 300);
  // 中间地带 → 用默认值
  for (let i = 0; i < 5; i++) noteChromiumLatency("mid.test", 600);
  assert.equal(chromiumHedgeMs("mid.test", 1200, 8000, 300), 1200);
  resetChannelTrust();
});

check("边缘黑洞重试：快速失败时确实再试一次（连接重置场景）", async () => {
  // 用一个「接受连接后立刻断开」的本地端口模拟连接被重置：
  // 请求会快速失败（ECONNRESET）→ 触发 isEdgeBlackhole → 换连接重试。
  const srv = createServer((_req, _res) => {
    _req.socket.destroy(); // 立刻断链 → 客户端侧 ECONNRESET
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  const url = `http://127.0.0.1:${port}/seg.ts`;
  let retried = 0;
  let thrown = null;
  try {
    await nodeHttpsBufferWithRetry(
      url,
      {},
      {
        timeoutMs: 2000,
        retries: 1,
        onRetry: () => {
          retried += 1;
        },
      },
    );
  } catch (e) {
    thrown = e;
  }
  await new Promise((r) => srv.close(r));
  assert.equal(retried, 1, "连接重置必须触发一次重试");
  assert.ok(thrown, "两次都失败时要把错误抛出来");
});

check("边缘黑洞重试：满超时（限流信号）不重试", async () => {
  // 满超时意味着 CDN 正在限流 —— 这时重试只会加倍请求量、让限流更严重。
  // 实测：不重试 4/8、带重试 4/8，成功率没提升但耗时从 8s 涨到 16s。
  const srv = createServer((_req, _res) => {
    // 故意不响应：制造挂死 → 硬超时
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  const url = `http://127.0.0.1:${port}/seg.ts`;
  let retried = 0;
  const t0 = Date.now();
  await nodeHttpsBufferWithRetry(
    url,
    {},
    {
      timeoutMs: 300,
      retries: 1,
      onRetry: () => {
        retried += 1;
      },
    },
  ).catch(() => {});
  const elapsed = Date.now() - t0;
  await new Promise((r) => srv.close(r));
  assert.equal(retried, 0, "满超时不该重试（交给上层退避熔断）");
  assert.ok(elapsed < 2500, `不该等两轮超时，实际 ${elapsed}ms`);
});

check("边缘黑洞重试：确定性错误不重试（一次就放弃）", async () => {
  let retried = 0;
  const err = new Error("HTTP 404");
  if (isEdgeBlackhole(err)) retried += 1;
  assert.equal(retried, 0, "确定性错误不该重试");

  let retried2 = 0;
  const err2 = new Error("下载已取消");
  if (isEdgeBlackhole(err2)) retried2 += 1;
  assert.equal(retried2, 0, "用户取消不该重试");
});

check("保底间隔：baseIntervalMs 让健康状态也保持请求速率上限", async () => {
  // 实测（hhls.jfly.xyz）：限流是累积型的 —— 前 20 片飞快，之后配额打满。
  // 「连续成功」不代表可以加速，真正的变量是请求速率。
  // 所以 baseIntervalMs 要在**没有失败**的时候也生效。
  const gate = createHostGate({ min: 2, max: 4, initial: 2, growAfter: 4, baseIntervalMs: 120 });
  const t0 = Date.now();
  await gate.acquire("c.test");
  gate.release("c.test");
  await gate.acquire("c.test"); // 第二次：应被保底间隔挡住
  const elapsed = Date.now() - t0;
  gate.release("c.test");
  assert.ok(elapsed >= 100, `第二次取名额应等保底间隔，实际 ${elapsed}ms`);
});

check("加档后不加速：失败过的 host 加档门槛翻倍（累积型限流的教训）", () => {
  const gate = createHostGate({ min: 2, max: 4, initial: 2, growAfter: 4 });
  // 全新 host：连续 4 次成功就加档
  for (let i = 0; i < 4; i++) gate.noteSuccess("new.test");
  assert.equal(gate.limitOf("new.test"), 3);
  // 失败过的 host：门槛翻倍（8 次），加档更保守
  const gate2 = createHostGate({ min: 2, max: 4, initial: 2, growAfter: 4 });
  gate2.noteFailure("old.test");
  for (let i = 0; i < 4; i++) gate2.noteSuccess("old.test");
  assert.equal(gate2.limitOf("old.test"), 2, "失败过的 host 不该这么快就加档");
  for (let i = 0; i < 4; i++) gate2.noteSuccess("old.test");
  assert.equal(gate2.limitOf("old.test"), 3, "连续成功够多后仍应加档");
});

check("边缘黑洞重试：真实实现里不可解析的地址不重试", async () => {
  let retried = 0;
  await nodeHttpsBufferWithRetry(
    "not-a-url",
    {},
    {
      retries: 1,
      onRetry: () => {
        retried += 1;
      },
    },
  ).catch(() => {});
  assert.equal(retried, 0, "地址不合法属于确定性错误，不该重试");
});

// --- 通道可信度与熔断（2026-11-22 实测：Chromium 网络服务高并发崩溃）----------
check("通道可信度：失败一次就标记为不可靠，成功一次清掉连续失败计数", () => {
  resetChannelTrust();
  assert.equal(chromiumLooksUnreliable("cdn.test"), false);
  noteChromiumFailure("cdn.test");
  assert.equal(chromiumLooksUnreliable("cdn.test"), true);
  // 成功一次 → 连续失败清零，但「历史上出过问题」仍为真（继续开竞速兜底）
  noteChromiumSuccess("cdn.test");
  assert.equal(chromiumLooksUnreliable("cdn.test"), true);
  resetChannelTrust();
  assert.equal(chromiumLooksUnreliable("cdn.test"), false);
});

check("熔断：连续失败 3 次打开熔断，冷却结束后自动关闭", () => {
  resetChannelTrust();
  const host = "crash.test";
  noteChromiumFailure(host);
  noteChromiumFailure(host);
  assert.equal(chromiumCircuitOpen(host), false, "还没到阈值不该熔断");
  noteChromiumFailure(host);
  assert.equal(chromiumCircuitOpen(host), true, "连续 3 次失败应熔断");
  // 冷却结束后自动恢复（用未来时刻模拟冷却已过）
  assert.equal(chromiumCircuitOpen(host, Date.now() + 60000), false);
  resetChannelTrust();
});

// --- 自适应并发闸门（AIMD）----------------------------------------------------
check("自适应闸门：起点 2，连续成功 4 片加一档，上限封顶", () => {
  const gate = createHostGate({ min: 2, max: 4, initial: 2, growAfter: 4 });
  assert.equal(gate.limitOf("a.test"), 2);
  for (let i = 0; i < 3; i++) gate.noteSuccess("a.test");
  assert.equal(gate.limitOf("a.test"), 2, "还没到 growAfter 不该加档");
  gate.noteSuccess("a.test");
  assert.equal(gate.limitOf("a.test"), 3, "连续成功 4 次应加一档");
  for (let i = 0; i < 8; i++) gate.noteSuccess("a.test");
  assert.equal(gate.limitOf("a.test"), 4, "不该超过上限");
});

check("自适应闸门：传输层失败折半，但不低于下限 2", () => {
  const gate = createHostGate({ min: 2, max: 4, initial: 4, growAfter: 4 });
  gate.noteFailure("b.test");
  assert.equal(gate.limitOf("b.test"), 2);
  gate.noteFailure("b.test");
  assert.equal(gate.limitOf("b.test"), 2, "不该低于下限（并发 1 会慢 400 倍）");
});

check("自适应闸门：每个 host 一条独立额度，互不影响", () => {
  const gate = createHostGate({ min: 2, max: 4, initial: 2, growAfter: 4 });
  for (let i = 0; i < 4; i++) gate.noteSuccess("good.test");
  assert.equal(gate.limitOf("good.test"), 3);
  assert.equal(gate.limitOf("bad.test"), 2, "别的 host 不该被牵连");
  gate.noteFailure("bad.test");
  assert.equal(gate.limitOf("bad.test"), 2);
  assert.equal(gate.limitOf("good.test"), 3);
});

check("自适应闸门：失败后该 host 自动降速，成功后恢复满速", async () => {
  const gate = createHostGate({ min: 2, max: 4, initial: 2, growAfter: 4 });
  gate.noteFailure("s.test");
  const s1 = gate.stats().find((x) => x.host === "s.test");
  assert.ok(s1.intervalMs > 0, "失败后应插入请求间隔（CDN 限流的正解是少发请求）");
  gate.noteFailure("s.test");
  const s2 = gate.stats().find((x) => x.host === "s.test");
  assert.ok(s2.intervalMs >= s1.intervalMs, "连续失败应进一步降速");
  gate.noteSuccess("s.test");
  const s3 = gate.stats().find((x) => x.host === "s.test");
  assert.equal(s3.intervalMs, 0, "恢复成功后应解除限速");
});

check("自适应闸门：连续失败到阈值触发整体熔断（host 级暂停，不是换通道）", async () => {
  const gate = createHostGate({
    min: 2,
    max: 4,
    initial: 2,
    growAfter: 4,
    tripCount: 3,
    cooldownMs: 1000,
  });
  gate.noteFailure("t.test");
  gate.noteFailure("t.test");
  assert.equal(gate.isTripped("t.test"), false, "还没到阈值不该熔断");
  gate.noteFailure("t.test");
  assert.equal(gate.isTripped("t.test"), true, "连续 3 次失败应熔断该 host");
  // 熔断期间 acquire 必须等冷却结束 —— 这正是 CDN 限流时的正解：
  // 期间一个请求都不发，而不是换个通道继续撞墙。
  const t0 = Date.now();
  await gate.acquire("t.test");
  const waited = Date.now() - t0;
  assert.ok(waited >= 900, `熔断期应等待冷却，实际只等了 ${waited}ms`);
  assert.equal(gate.isTripped("t.test"), false, "冷却后应自动恢复");
});

check("熔断冷却后进入半开：只放 1 个请求试探，其余排队（防惊群）", async () => {
  // 真实故障：冷却一到就放开 6 路并发 → 6 个请求同时打过去 → CDN 再次限流
  // → 再次熔断，永远出不来（实测分片 15 之后全灭）。
  const gate = createHostGate({
    min: 2,
    max: 4,
    initial: 2,
    growAfter: 4,
    tripCount: 3,
    cooldownMs: 300,
  });
  gate.noteFailure("h.test");
  gate.noteFailure("h.test");
  gate.noteFailure("h.test");
  assert.equal(gate.isTripped("h.test"), true);
  let admitted = 0;
  const waiters = [];
  for (let i = 0; i < 5; i++) {
    waiters.push(
      gate.acquire("h.test").then(() => {
        admitted += 1;
        // 模拟「这一片下载完了，归还名额」
        setTimeout(() => gate.release("h.test"), 5);
      }),
    );
  }
  // 等冷却结束（300ms）+ 半开放行
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(admitted, 1, `半开期只应放 1 个请求试探，实际放了 ${admitted} 个`);
  // 试探成功 → 全面恢复，其余等待者应被放行
  gate.noteSuccess("h.test");
  await Promise.all(waiters);
  assert.equal(admitted, 5, "试探成功后其余等待者都应被放行");
  assert.equal(gate.limitOf("h.test"), 2, "恢复后并发额度回到起点");
});

check("半开试探失败 → 重新熔断且冷却时间翻倍", async () => {
  const gate = createHostGate({
    min: 2,
    max: 4,
    initial: 2,
    growAfter: 4,
    tripCount: 3,
    cooldownMs: 300,
  });
  gate.noteFailure("r.test");
  gate.noteFailure("r.test");
  gate.noteFailure("r.test");
  await new Promise((r) => setTimeout(r, 400)); // 等冷却结束进入半开
  const p = gate.acquire("r.test");
  await new Promise((r) => setTimeout(r, 30));
  gate.noteFailure("r.test"); // 试探失败
  assert.equal(gate.isTripped("r.test"), true, "试探失败应重新熔断");
  const s = gate.stats().find((x) => x.host === "r.test");
  assert.ok(s.trippedInMs > 300, `冷却时间应翻倍，实际剩 ${s.trippedInMs}ms`);
  await p.catch(() => {});
});

check("自适应闸门：额度用满后排队，归还名额时立刻放行等待者", async () => {
  const gate = createHostGate({ min: 2, max: 2, initial: 2, growAfter: 4 });
  let acquired = 0;
  const p1 = gate.acquire("q.test").then(() => acquired++);
  const p2 = gate.acquire("q.test").then(() => acquired++);
  // acquire 是 async（内部要等熔断冷却 / 节流间隔），给几个微任务让它跑完
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(acquired, 2, "额度 2 时应放行 2 个");
  let third = false;
  const p3 = gate.acquire("q.test").then(() => {
    third = true;
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(third, false, "第 3 个必须排队");
  gate.release("q.test");
  await Promise.all([p1, p2, p3]);
  assert.equal(third, true, "归还名额后应立刻放行等待者");
});

// --- 硬超时（不依赖底层是否响应取消信号）--------------------------------------
check("withHardTimeout：任务按时完成就正常返回", async () => {
  const r = await withHardTimeout(Promise.resolve("ok"), 1000, "测试");
  assert.equal(r, "ok");
});

check("withHardTimeout：任务挂死时到点必定 reject（不靠 abort）", async () => {
  // 真实故障：Chromium 网络服务卡死后，abort 收到后 251 秒才生效，
  // 界面会一直停在「0 B 已下载 · 等待响应 Ns」。硬超时必须自己兜底。
  const t0 = Date.now();
  let thrown = null;
  try {
    await withHardTimeout(new Promise(() => {}), 120, "测试通道");
  } catch (e) {
    thrown = e;
  }
  const ms = Date.now() - t0;
  assert.ok(thrown, "挂死的任务必须被硬超时拒绝");
  assert.match(String(thrown.message), /测试通道超时/);
  assert.ok(ms < 1500, `应在超时后立刻返回，实际 ${ms}ms`);
});

check("withHardTimeout：超时后底层任务迟到的失败不产生 unhandled rejection", async () => {
  const seen = [];
  const onUnhandled = (e) => seen.push(e);
  process.on("unhandledRejection", onUnhandled);
  const late = new Promise((_, reject) => setTimeout(() => reject(new Error("迟到的失败")), 200));
  await withHardTimeout(late, 50, "测试").catch(() => {});
  await new Promise((r) => setTimeout(r, 300));
  process.off("unhandledRejection", onUnhandled);
  assert.equal(seen.length, 0, "迟到失败不该冒泡成 unhandledRejection");
});

// 异步用例全部跑完再出结论（任一失败会让本模块 reject → 退出码非 0）
await Promise.all(pending);
console.log(`[grabber] 结论：PASS（${passed} 项）`);
