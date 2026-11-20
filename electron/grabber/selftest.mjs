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

const HERE = dirname(fileURLToPath(import.meta.url));
const requireCjs = createRequire(join(HERE, "content-preload.cjs"));
const g = requireCjs("./content-preload.cjs");
const s = await import("./stream.mjs");

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

console.log("[grabber] 纯函数自检");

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
  assert.equal(s.isMediaSegmentUrl("https://cdn.test/hls/frame00305.jpg"), false);
  assert.equal(s.isMediaSegmentUrl("https://cdn.test/hls/seg1.ts"), true);
  assert.equal(s.isMediaSegmentUrl("https://cdn.test/dash/seg-12.m4s"), true);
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
import { isMainProcessRequest, shouldFallbackToNode, progressNote } from "./netguard.mjs";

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

console.log(`[grabber] 结论：PASS（${passed} 项）`);
