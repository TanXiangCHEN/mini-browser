#!/usr/bin/env node
/**
 * 标准 HLS AES-128 解密 · 纯函数 + 本地 HTTP 链路 + 静态接线自检
 * （npm run crypto:check）
 *
 * 背景：下载器过去见到 #EXT-X-KEY 就整单拒绝，于是加密 HLS 一律 0 B。
 * 现在支持标准 METHOD=AES-128：密钥随清单下发，用播放页会话正常请求，
 * 逐片 aes-128-cbc 解密后再拼装。DRM / SAMPLE-AES / cenc 仍明确不解密。
 *
 * 本脚本不访问外网、不针对任何站点：本地起一个 HTTP 服务模拟加密 HLS，
 * 走完「清单 → 密钥 → 密文分片 → 解密 → 明文」整条链路并逐字节比对。
 */
import { readFileSync } from 'node:fs';
import { createServer, get as httpRequest } from 'node:http';
import { createCipheriv } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHls } from '../electron/grabber/stream.mjs';
import {
  isStandardAes128,
  assertAes128Key,
  aesIvBuffer,
  decryptAes128Segment,
  aesSegmentPlan,
  AES128_KEY_BYTES,
} from '../electron/grabber/aes128.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const streamSrc = read('electron/grabber/stream.mjs');
const aesSrc = read('electron/grabber/aes128.mjs');
const diagSrc = read('electron/grabber/stream-diagnosis.mjs');
import { readMainSource } from './main-source.mjs';
const mainSrc = readMainSource(ROOT);
const e2eSrc = read('scripts/verify-grabber.mjs');
const pkgSrc = read('package.json');
const verifySrc = read('scripts/verify-all.mjs');

let pass = 0;
const failures = [];
function check(name, fn) {
  try {
    if (fn() === false) throw new Error('断言返回 false');
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL  ${name} · ${err?.message ?? err}`);
  }
}
function has(src, needle, label = '源码') {
  if (!src.includes(needle)) throw new Error(`${label} 缺少：${needle}`);
  return true;
}
// 语义化匹配：容忍单双引号、换行与缩进差异，只校验符号 / 字段 / 行为标记本身。
function hasPattern(src, re, label = '源码') {
  if (!re.test(src)) throw new Error(`${label} 未匹配模式：${re}`);
  return true;
}

const KEY = Buffer.alloc(AES128_KEY_BYTES, 0x5a);
const IV_TEXT = '0x00000000000000000000000000000007';
const IV = Buffer.from(IV_TEXT.slice(2), 'hex');
const PLAINS = ['AES-SEG-1\n', 'AES-SEG-2\n', 'AES-SEG-3\n'];
const encrypt = (text) => {
  const c = createCipheriv('aes-128-cbc', KEY, IV);
  c.setAutoPadding(true);
  return Buffer.concat([c.update(Buffer.from(text, 'utf8')), c.final()]);
};

console.log('[crypto] 标准 HLS AES-128 解密自检');

// --- 一、清单解析：KEY / IV / 轮换 / METHOD=NONE / DRM --------------------------
const PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-MEDIA-SEQUENCE:7',
  `#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=${IV_TEXT}`,
  '#EXTINF:2,',
  'seg-1.ts',
  '#EXTINF:2,',
  'seg-2.ts',
  '#EXT-X-KEY:METHOD=NONE',
  '#EXTINF:2,',
  'seg-3.ts',
  '#EXT-X-ENDLIST',
  '',
].join('\n');
const parsed = parseHls(PLAYLIST, 'https://cdn.test/hls/index.m3u8');

check(
  '解析标准 AES-128 清单：aes128=true / drm=false',
  () => parsed.aes128 === true && parsed.drm === false && parsed.encrypted === true,
);

check(
  '相对密钥 URI 解析成绝对地址，IV 与分片一道保存',
  () =>
    parsed.segments[0].key === 'https://cdn.test/hls/key.bin' &&
    parsed.segments[0].iv === IV_TEXT &&
    parsed.segments[0].method === 'AES-128',
);

check(
  'media sequence 逐片递增，缺省 IV 时更有据可依',
  () => parsed.mediaSequence === 7 && parsed.segments.map((s) => s.sequence).join(',') === '7,8,9',
);

check(
  'METHOD=NONE 之后的分片不再加密',
  () => parsed.segments[2].method === '' && parsed.segments[2].key === '',
);

check('密钥轮换：两个 KEY 分别绑到各自分片', () => {
  const p = parseHls(
    [
      '#EXTM3U',
      '#EXT-X-KEY:METHOD=AES-128,URI="a.key"',
      '#EXTINF:2,',
      '1.ts',
      '#EXT-X-KEY:METHOD=AES-128,URI="b.key"',
      '#EXTINF:2,',
      '2.ts',
      '',
    ].join('\n'),
    'https://cdn.test/v/',
  );
  return (
    p.segments[0].key.endsWith('/a.key') &&
    p.segments[1].key.endsWith('/b.key') &&
    aesSegmentPlan(p.segments).keyUris.length === 2
  );
});

check('SAMPLE-AES / 未知方法标成 drm，不当成可解密内容', () => {
  const p = parseHls(
    ['#EXTM3U', '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://license"', '#EXTINF:2,', '1.ts', ''].join(
      '\n',
    ),
    'https://cdn.test/v/',
  );
  return p.drm === true && p.aes128 === false && !isStandardAes128('SAMPLE-AES');
});

check(
  '明文清单不产生任何密钥计划',
  () =>
    parseHls('#EXTM3U\n#EXTINF:2,\n1.ts\n', 'https://cdn.test/').encrypted === false &&
    aesSegmentPlan(parseHls('#EXTM3U\n#EXTINF:2,\n1.ts\n', 'https://cdn.test/').segments).size ===
      0,
);

// --- 二、解密纯函数 -------------------------------------------------------------
check(
  '密钥长度严格 16 字节，错误页不会当密钥用',
  () =>
    assertAes128Key(KEY).length === 16 &&
    (() => {
      try {
        assertAes128Key(Buffer.from('<html>error</html>'));
        return false;
      } catch (e) {
        return /16 字节/.test(e.message);
      }
    })(),
);

check(
  'IV：显式 0x 值 / 缺省时按 media sequence 生成大端 16 字节',
  () =>
    aesIvBuffer(IV_TEXT).equals(IV) &&
    aesIvBuffer('', 7).equals(IV) &&
    aesIvBuffer('', 0).equals(Buffer.alloc(16)),
);

check('IV 非法十六进制明确报错', () => {
  try {
    aesIvBuffer('0x' + 'f'.repeat(34));
    return false;
  } catch (e) {
    return /IV/.test(e.message);
  }
});

check('加解密往返逐字节一致（PKCS#7 自动填充）', () =>
  PLAINS.every((s) => decryptAes128Segment(encrypt(s), KEY, IV_TEXT).toString('utf8') === s),
);

check(
  '密文长度非 16 倍数 / 空响应 / 错密钥都明确失败',
  () =>
    (() => {
      try {
        decryptAes128Segment(Buffer.alloc(17), KEY, IV_TEXT);
        return false;
      } catch (e) {
        return /16 的倍数/.test(e.message);
      }
    })() &&
    (() => {
      try {
        decryptAes128Segment(Buffer.alloc(0), KEY, IV_TEXT);
        return false;
      } catch (e) {
        return /空响应/.test(e.message);
      }
    })() &&
    (() => {
      // 随机密钥有极小概率恰好通过 PKCS#7 校验，用「抛错或明文不一致」判定更稳。
      try {
        const out = decryptAes128Segment(encrypt(PLAINS[0]), Buffer.alloc(16, 0x01), IV_TEXT);
        return !out.equals(Buffer.from(PLAINS[0], 'utf8'));
      } catch (e) {
        return /解密失败/.test(e.message);
      }
    })(),
);

check('分片计划按 URL 索引、密钥 URI 去重、跳过 DRM 段', () => {
  const plan = aesSegmentPlan(parsed.segments);
  return (
    plan.size === 2 &&
    plan.keyUris.length === 1 &&
    plan.byUrl.get('https://cdn.test/hls/seg-1.ts').sequence === 7
  );
});

// --- 三、本地 HTTP：清单 → 密钥 → 密文分片 → 解密 → 明文 -------------------------
const httpGet = (url) =>
  new Promise((resolve, reject) => {
    const req = httpRequest(url, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('error', reject);
  });

/** 清单里前两片加密、第三片 METHOD=NONE 明文：顺便验证混合清单不会误解密 */
const pages = {
  '/hls/aes.m3u8': ['application/vnd.apple.mpegurl', Buffer.from(PLAYLIST, 'utf8')],
  '/hls/key.bin': ['application/octet-stream', KEY],
  '/hls/seg-1.ts': ['video/mp2t', encrypt(PLAINS[0])],
  '/hls/seg-2.ts': ['video/mp2t', encrypt(PLAINS[1])],
  '/hls/seg-3.ts': ['video/mp2t', Buffer.from(PLAINS[2], 'utf8')],
};
const server = createServer((req, res) => {
  const path = String(req.url || '').split('?')[0];
  const entry = pages[path];
  if (!entry) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': entry[0], 'Content-Length': entry[1].length });
  res.end(entry[1]);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
let roundTrip = { ok: false, planSize: 0, bytes: 0 };
try {
  const listUrl = base + '/hls/aes.m3u8';
  const p = parseHls((await httpGet(listUrl)).toString('utf8'), listUrl);
  const plan = aesSegmentPlan(p.segments);
  const key = assertAes128Key(await httpGet(plan.keyUris[0]));
  const out = [];
  for (const s of p.segments) {
    const cipher = await httpGet(s.url);
    const info = plan.byUrl.get(s.url);
    out.push(info ? decryptAes128Segment(cipher, key, info.iv, info.sequence) : cipher);
  }
  const merged = Buffer.concat(out);
  roundTrip = {
    ok: merged.toString('utf8') === PLAINS.join(''),
    planSize: plan.size,
    bytes: merged.length,
  };
} finally {
  server.close();
}
check(
  '本地 HTTP 全链路：清单 → 密钥 → 密文 → 解密 → 明文逐字节一致',
  () =>
    roundTrip.ok &&
    roundTrip.planSize === 2 &&
    roundTrip.bytes === Buffer.byteLength(PLAINS.join('')),
);

// --- 四、主进程接线：两条下载路径都解密，DRM 仍拒绝 ------------------------------
check(
  '主进程导入 aes128 纯函数模块',
  () =>
    has(mainSrc, 'aesSegmentPlan, assertAes128Key, decryptAes128Segment') &&
    has(mainSrc, './grabber/aes128.mjs'),
);

check(
  'parseHls 保留 method / sequence 并区分 aes128 与 drm',
  () =>
    hasPattern(streamSrc, /method:\s*keyMethod,\s*sequence:\s*seqCounter\+\+/, '分片字段') &&
    has(streamSrc, 'aes128: methods.some((m) => m === "AES-128")') &&
    has(streamSrc, 'drm: methods.some((m) => m !== "AES-128")') &&
    has(streamSrc, '#EXT-X-MEDIA-SEQUENCE'),
);

check(
  'DRM / 未知加密仍在解析阶段拒绝，不落盘',
  () =>
    has(mainSrc, 'if (parsed.drm) {') &&
    has(mainSrc, 'SAMPLE-AES / DRM 加密，需要许可证与 CDM') &&
    has(mainSrc, '未知的加密方式，本工具不解密'),
);

check(
  '加密 fMP4 init 段明确说明边界，不产出坏文件',
  () =>
    has(mainSrc, '带加密的 fMP4 初始化段（EXT-X-MAP）') &&
    has(mainSrc, 'parsed.init || segments[0]?.init'),
);

check(
  '密钥用播放页会话正常请求，长度校验后缓存',
  () =>
    has(mainSrc, 'aesPlan = aesSegmentPlan(segments)') &&
    has(mainSrc, 'stage: "密钥获取"') &&
    has(mainSrc, 'keys.set(uri, assertAes128Key(buffer))') &&
    has(mainSrc, 'err.stage = "密钥获取"'),
);

check('解密发生在内容防线之前，密文不会被当成视频落盘', () => {
  const atDecrypt = mainSrc.indexOf('buf = decrypt(buf, urls[i])');
  const atGuard = mainSrc.indexOf('const bodyKind = classifyMediaBuffer(buf)');
  return (
    atDecrypt > 0 &&
    atGuard > atDecrypt &&
    has(mainSrc, 'const decrypt = typeof opts.decrypt === "function" ? opts.decrypt : null')
  );
});

check('小片数 / 长视频 / 音频轨三条路径都带上 decrypt', () => {
  // 源码把参数对象逐行排版，旧断言要求同一行字面量，&& 又在首项就短路，
  // 于是「返回 false」却说不清哪条路径丢了 decrypt。这里逐路径校验行为标记。
  const longStart = mainSrc.indexOf('async function assembleLargeStream(');
  const longEnd = mainSrc.indexOf('async function assembleStream(', longStart);
  const smallStart = mainSrc.indexOf('const videoBuffers = await downloadSegments(');
  if (longStart < 0 || longEnd < 0 || smallStart < 0) {
    throw new Error('找不到 assembleLargeStream / assembleStream / downloadSegments 路径边界');
  }
  // 长视频入口：decrypt 随 aesLabel 一起透传给分段函数。
  hasPattern(mainSrc, /decrypt,\s*aesLabel: aesLabel\(\)/, '长视频入口');
  // 长视频：视频轨 + 音频轨两条 forEachSegment 都带 decrypt。
  const longLoops = (
    mainSrc
      .slice(longStart, longEnd)
      .match(/signal,\s*maxBytes: STREAM_MAX_TOTAL_BYTES,\s*decrypt,/g) || []
  ).length;
  if (longLoops < 2) throw new Error(`长视频路径仅 ${longLoops} 条分段调用带 decrypt`);
  // 小片数：视频轨 + 音频轨两条 downloadSegments 都带 decrypt。
  const smallLoops = (mainSrc.slice(smallStart).match(/signal,\s*decrypt,/g) || []).length;
  if (smallLoops < 2) throw new Error(`小片数路径仅 ${smallLoops} 条分段调用带 decrypt`);
  return true;
});

check(
  '解密失败按不可重试处理，给出分片号与原因',
  () =>
    has(mainSrc, 'err.nonRetryable = true') &&
    has(mainSrc, '个分片解密失败') &&
    has(mainSrc, 'err.stage = "AES-128 解密"'),
);

check('完成时标注「AES-128 已解密」，让用户知道做过解密', () => has(mainSrc, 'AES-128 已解密'));

check(
  '密钥获取失败有专门诊断，不再笼统说防盗链',
  () =>
    has(diagSrc, 'const keyStage = /密钥/.test(stage)') &&
    has(diagSrc, '清单里的 HLS 解密密钥取不到'),
);

// --- 五、真实 Electron E2E 与门禁 -----------------------------------------------
check(
  'E2E fixture 提供真实 AES-128 清单 / 16 字节密钥 / 3 个密文分片',
  () =>
    has(e2eSrc, 'const HLS_AES = [') &&
    has(e2eSrc, 'METHOD=AES-128,URI="aes.key"') &&
    hasPattern(e2eSrc, /['"]\/hls\/aes\.key['"]/, '密钥路由') &&
    has(e2eSrc, 'AES_CIPHERS[2]') &&
    has(e2eSrc, 'OMNIBOX_GRABBER_E2E_AES: AES_MERGED'),
);

check(
  'DRM fixture 仍验证「明确拒绝、不落盘」',
  () => has(e2eSrc, 'METHOD=SAMPLE-AES') && has(mainSrc, '/加密/'),
);

check(
  'headless E2E 正面验证解密后明文逐字节一致',
  () =>
    has(mainSrc, 'P2a AES-128 解密') &&
    has(mainSrc, 'OMNIBOX_GRABBER_E2E_AES') &&
    has(mainSrc, 'const aesPath = await waitForContent(beforeAes, aesExpect)'),
);

check(
  'package.json 暴露 crypto:check 并纳入 verify:all',
  () =>
    has(pkgSrc, '"crypto:check"') &&
    hasPattern(verifySrc, /\{\s*name:\s*['"]crypto:check['"]/, 'verify-all 步骤'),
);

console.log('');
if (failures.length) {
  console.log(`[crypto] 结论：FAIL（${failures.length} 项）`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log(`[crypto] 结论：PASS（${pass} 项）`);
