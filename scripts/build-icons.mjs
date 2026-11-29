/**
 * W2 · 生成商店 / 桌面图标（零运行时外部依赖）。
 *
 * 设计源：「曜石银棱 · 3D 水晶徽记」——以用户指定的桌面图标图为蓝本：
 * 竖向细长的多面黑曜石，左上受冷银高光 / 右下入暗，银白棱线勾边，
 * 中心嵌圆环形徽记，整体为冷黑白高级质感。
 *
 * 渲染策略：
 *   方形图标全部由 build/ai-icon/icon-desktop-source.png 直接双三次缩小，
 *   不做程序化重绘；≤56px 仅对中心圆环徽记银线做轻度补亮，避免 logo 缩没。
 *   宽幅图（商店 Wide310x150）仍走程序化 wide 布局，左侧水晶 + 右侧标签横线。
 *
 * 产出：
 *   build/icon.png                     256×256（electron-builder NSIS / 通用）
 *   build/icon-hd.png                  512×512（高清预览 / 宣传素材）
 *   build/icon.ico                     多尺寸 ICO（16/32/48/64/128/256，内嵌 PNG）
 *   build/appx/StoreLogo.png           50×50
 *   build/appx/Square44x44Logo.png     44×44
 *   build/appx/Square150x150Logo.png   150×150
 *   build/appx/Wide310x150Logo.png     310×150
 *
 * 用法：node scripts/build-icons.mjs [--check]
 *   --check 只校验现有文件存在、尺寸正确且设计契约成立，不重写。
 */
import { deflateSync, inflateSync } from 'node:zlib';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SS = 6; // 程序化档超采样倍率：6×6 子采样，小尺寸边缘更干净
const SOURCE_REL = 'build/ai-icon/icon-desktop-source.png';
const checkOnly = process.argv.includes('--check');

// ---- 极简 PNG 编解码器（RGBA8 / filter 0 / zlib）----
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crc]);
}
function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}
/** 解码 8bit 非隔行 RGB/RGBA PNG（生成器自身与 ffmpeg 输出均符合） */
function decodePng(buf) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(sig)) throw new Error('不是合法 PNG');
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  const channels = colorType === 2 ? 3 : colorType === 6 ? 4 : 0;
  if (!width || !height || bitDepth !== 8 || !channels || interlace !== 0)
    throw new Error(`不支持的 PNG 格式：${width}×${height} depth=${bitDepth} type=${colorType}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(width * height * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    const line = Buffer.from(raw.subarray(rowStart + 1, rowStart + 1 + stride));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? line[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v = line[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) v += paeth(a, b, c);
      else if (filter !== 0) throw new Error(`未知 PNG filter ${filter}`);
      line[i] = v & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const s = x * channels;
      const d = (y * width + x) * 4;
      out[d] = line[s];
      out[d + 1] = line[s + 1];
      out[d + 2] = line[s + 2];
      out[d + 3] = channels === 4 ? line[s + 3] : 255;
    }
    prev = line;
  }
  return { width, height, data: out };
}
function encodeIco(entries) {
  const count = entries.length;
  const head = Buffer.alloc(6 + 16 * count);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(count, 4);
  let offset = head.length;
  for (let i = 0; i < count; i++) {
    const { size, png } = entries[i];
    const e = 6 + 16 * i;
    head[e] = size >= 256 ? 0 : size;
    head[e + 1] = size >= 256 ? 0 : size;
    head[e + 2] = 0;
    head[e + 3] = 0;
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(png.length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += png.length;
  }
  return Buffer.concat([head, ...entries.map((e) => e.png)]);
}
const PNG_SIZE = (buf) => ({ width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) });

// ---- Mitchell-Netravali 双三次重采样（低过冲，避免金线边缘出现彩虹镶边）----
function filterKernel(x) {
  const ax = Math.abs(x);
  const B = 1 / 3;
  const C = 1 / 3;
  if (ax < 1) {
    return ((12 - 9 * B - 6 * C) * ax ** 3 + (-18 + 12 * B + 6 * C) * ax ** 2 + (6 - 2 * B)) / 6;
  }
  if (ax < 2) {
    return (
      ((-B - 6 * C) * ax ** 3 +
        (6 * B + 30 * C) * ax ** 2 +
        (-12 * B - 48 * C) * ax +
        (8 * B + 24 * C)) /
      6
    );
  }
  return 0;
}
function resample(src, dstW, dstH) {
  const clampI = (v, hi) => Math.max(0, Math.min(hi, v));
  const tmp = Buffer.alloc(dstW * src.height * 4);
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < dstW; x++) {
      const sx = ((x + 0.5) / dstW) * src.width - 0.5;
      const base = Math.floor(sx);
      let wa = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = -2; k <= 3; k++) {
        const ix = clampI(base + k, src.width - 1);
        const w = filterKernel(sx - ix);
        if (!w) continue;
        const si = (y * src.width + ix) * 4;
        const alpha = src.data[si + 3] / 255;
        wa += w;
        a += w * alpha;
        r += w * src.data[si] * alpha;
        g += w * src.data[si + 1] * alpha;
        b += w * src.data[si + 2] * alpha;
      }
      const di = (y * dstW + x) * 4;
      if (a > 0) {
        tmp[di] = clamp(Math.round(r / a), 0, 255);
        tmp[di + 1] = clamp(Math.round(g / a), 0, 255);
        tmp[di + 2] = clamp(Math.round(b / a), 0, 255);
      }
      tmp[di + 3] = clamp(Math.round((a / wa) * 255), 0, 255);
    }
  }
  const dst = Buffer.alloc(dstW * dstH * 4);
  for (let y = 0; y < dstH; y++) {
    const sy = ((y + 0.5) / dstH) * src.height - 0.5;
    const base = Math.floor(sy);
    for (let x = 0; x < dstW; x++) {
      let wa = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = -2; k <= 3; k++) {
        const iy = clampI(base + k, src.height - 1);
        const w = filterKernel(sy - iy);
        if (!w) continue;
        const si = (iy * dstW + x) * 4;
        const alpha = tmp[si + 3] / 255;
        wa += w;
        a += w * alpha;
        r += w * tmp[si] * alpha;
        g += w * tmp[si + 1] * alpha;
        b += w * tmp[si + 2] * alpha;
      }
      const di = (y * dstW + x) * 4;
      if (a > 0) {
        dst[di] = clamp(Math.round(r / a), 0, 255);
        dst[di + 1] = clamp(Math.round(g / a), 0, 255);
        dst[di + 2] = clamp(Math.round(b / a), 0, 255);
      }
      dst[di + 3] = clamp(Math.round((a / wa) * 255), 0, 255);
    }
  }
  return dst;
}

// ---- 几何与颜色（程序化小尺寸档）----
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const hex = (s) => [
  parseInt(s.slice(1, 3), 16),
  parseInt(s.slice(3, 5), 16),
  parseInt(s.slice(5, 7), 16),
];
const BG_CENTER = hex('#17171f');
const BG_EDGE = hex('#06070a');
const SILVER = hex('#cdd4e2');
const ICE = hex('#f2f5fb');
const DEEP = hex('#0a0b10');
const LIT = hex('#545b6b');
const EMBLEM_BG = hex('#0b0c12');

function sdRoundRect(px, py, x0, y0, x1, y1, r) {
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const hx = (x1 - x0) / 2 - r;
  const hy = (y1 - y0) / 2 - r;
  const qx = Math.abs(px - cx) - hx;
  const qy = Math.abs(py - cy) - hy;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
function sdCapsule(px, py, ax, ay, bx, by, halfWidth) {
  const vx = bx - ax;
  const vy = by - ay;
  const t = clamp(((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy), 0, 1);
  return Math.hypot(px - ax - t * vx, py - ay - t * vy) - halfWidth;
}
function coverage(d) {
  return d < 0 ? 1 : 0;
}
function over(dst, color, alpha) {
  if (alpha <= 0) return dst;
  if (alpha >= 1) return [...color, 1];
  return [
    dst[0] * (1 - alpha) + color[0] * alpha,
    dst[1] * (1 - alpha) + color[1] * alpha,
    dst[2] * (1 - alpha) + color[2] * alpha,
    1,
  ];
}
function inTri(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

// 立体宝石顶点：顶台面、冠肩、腰部、底尖；U/C 为内部切点
const GEM = {
  T: [0.5, 0.015],
  TL: [0.34, 0.18],
  TR: [0.66, 0.18],
  A: [0.22, 0.35],
  B: [0.78, 0.35],
  L: [0.09, 0.52],
  R: [0.91, 0.52],
  U: [0.5, 0.3],
  C: [0.5, 0.52],
  D: [0.5, 0.985],
};
const FACETS = [
  { p: [GEM.T, GEM.TL, GEM.U], k: 0.94 },
  { p: [GEM.T, GEM.U, GEM.TR], k: 0.26 },
  { p: [GEM.TL, GEM.A, GEM.U], k: 0.76 },
  { p: [GEM.TR, GEM.U, GEM.B], k: 0.2 },
  { p: [GEM.A, GEM.L, GEM.C], k: 0.9 },
  { p: [GEM.A, GEM.C, GEM.U], k: 0.62 },
  { p: [GEM.U, GEM.C, GEM.B], k: 0.34 },
  { p: [GEM.B, GEM.C, GEM.R], k: 0.16 },
  { p: [GEM.L, GEM.C, GEM.D], k: 0.56 },
  { p: [GEM.C, GEM.R, GEM.D], k: 0.08 },
].map((f) => ({ ...f, color: mix(DEEP, LIT, f.k) }));
const EDGES_OUTER = [
  [GEM.T, GEM.TL],
  [GEM.TL, GEM.A],
  [GEM.A, GEM.L],
  [GEM.L, GEM.D],
  [GEM.D, GEM.R],
  [GEM.R, GEM.B],
  [GEM.B, GEM.TR],
  [GEM.TR, GEM.T],
  [GEM.L, GEM.C],
  [GEM.C, GEM.R],
].map(([a, b]) => [a[0], a[1], b[0], b[1]]);
// 中轴只在 ≥32px 出现：16px 画出来会变成压过徽记的十字，破坏剪影
const EDGES_VERTICAL = [[GEM.T, GEM.D]].map(([a, b]) => [a[0], a[1], b[0], b[1]]);
const EDGES_INNER = [
  [GEM.TL, GEM.U],
  [GEM.U, GEM.TR],
  [GEM.A, GEM.U],
  [GEM.U, GEM.B],
  [GEM.U, GEM.C],
  [GEM.A, GEM.C],
  [GEM.B, GEM.C],
  [GEM.C, GEM.D],
].map(([a, b]) => [a[0], a[1], b[0], b[1]]);
const HIGHLIGHT = [
  [0.505, 0.025, 0.345, 0.18],
  [0.345, 0.18, 0.225, 0.35],
  [0.225, 0.35, 0.095, 0.515],
];

/** 按像素预算裁剪细节：compact ≤20 / standard ≤56 / full >56 */
function tierOf(size, wide) {
  const n = wide ? Math.min(size, Math.round(size * 0.48)) : size;
  return n <= 20 ? 'compact' : n <= 56 ? 'standard' : 'full';
}
function pixel(u, v, mainBox, wide, tier, rimW) {
  let out = [0, 0, 0, 0];
  const corner = wide ? 0.09 : 0.22;
  const bg = sdRoundRect(u, v, 0, 0, 1, 1, corner);
  if (bg > 0.02) return out;
  const radial = clamp(Math.hypot(u - 0.5, v - 0.45) / 0.72, 0, 1);
  out = over(out, mix(BG_CENTER, BG_EDGE, radial), coverage(bg));
  const rim = coverage(bg) * (1 - coverage(bg + rimW));
  out = over(out, ICE, rim * 0.22);

  if (wide) {
    for (const [ax, ay, bx, by] of [
      [0.74, 0.36, 0.94, 0.36],
      [0.74, 0.5, 0.89, 0.5],
      [0.74, 0.64, 0.84, 0.64],
    ]) {
      out = over(out, SILVER, coverage(sdCapsule(u, v, ax, ay, bx, by, 0.016)) * 0.8);
    }
  }

  const [x0, y0, x1, y1] = mainBox;
  const nx = (u - x0) / (x1 - x0);
  const ny = (v - y0) / (y1 - y0);
  if (nx < -0.05 || nx > 1.05 || ny < -0.05 || ny > 1.05) return out;

  if (tier !== 'compact') {
    for (const f of FACETS) {
      const [a, b, c] = f.p;
      if (inTri(nx, ny, a[0], a[1], b[0], b[1], c[0], c[1])) {
        out = over(out, f.color, 1);
        break;
      }
    }
  }

  const edgeW = tier === 'compact' ? 0.038 : tier === 'standard' ? 0.018 : 0.012;
  const edges =
    tier === 'compact' ? EDGES_OUTER : [...EDGES_OUTER, ...EDGES_VERTICAL, ...EDGES_INNER];
  let edgeAlpha = 0;
  for (const [ax, ay, bx, by] of edges) {
    edgeAlpha = Math.max(edgeAlpha, coverage(sdCapsule(nx, ny, ax, ay, bx, by, edgeW)));
  }
  out = over(out, SILVER, edgeAlpha);
  if (tier !== 'compact') {
    let hi = 0;
    for (const [ax, ay, bx, by] of HIGHLIGHT) {
      hi = Math.max(hi, coverage(sdCapsule(nx, ny, ax, ay, bx, by, edgeW * 0.4)));
    }
    out = over(out, ICE, hi * 0.5);
  }

  // 中心圆环徽记：compact 只画双环，standard/full 补圆角方牌与上下左右刻度
  const ex = 0.5;
  const ey = 0.48;
  if (tier !== 'compact') {
    const badge = sdRoundRect(nx, ny, 0.37, 0.35, 0.63, 0.61, 0.03);
    out = over(out, EMBLEM_BG, coverage(badge));
    const badgeEdge = coverage(badge) * (1 - coverage(badge + edgeW * 0.8));
    out = over(out, SILVER, badgeEdge * 0.55);
  }
  const ringW = tier === 'compact' ? edgeW : edgeW * 0.85;
  const dist = Math.hypot(nx - ex, ny - ey);
  const outer = coverage(Math.abs(dist - 0.1) - ringW);
  const inner = coverage(Math.abs(dist - 0.052) - ringW * 0.8);
  out = over(out, SILVER, Math.max(outer, inner) * 0.82);
  if (tier !== 'compact') {
    const ticks = Math.max(
      coverage(sdCapsule(nx, ny, 0.38, ey, 0.42, ey, edgeW * 0.35)),
      coverage(sdCapsule(nx, ny, 0.58, ey, 0.62, ey, edgeW * 0.35)),
      coverage(sdCapsule(nx, ny, ex, 0.35, ex, 0.38, edgeW * 0.35)),
    );
    out = over(out, ICE, ticks * 0.7);
  }
  return out;
}
function renderProcedural(width, height, wide) {
  const rgba = Buffer.alloc(width * height * 4);
  const tier = tierOf(width, wide);
  const rimW = 0.8 / Math.min(width, height);
  const mainBox = wide ? [0.04, 0.08, 0.68, 0.92] : [0.02, 0.02, 0.98, 0.98];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = (x + (sx + 0.5) / SS) / width;
          const v = (y + (sy + 0.5) / SS) / height;
          const p = pixel(u, v, mainBox, wide, tier, rimW);
          r += p[0] * p[3];
          g += p[1] * p[3];
          b += p[2] * p[3];
          a += p[3];
        }
      }
      const i = (y * width + x) * 4;
      const n = SS * SS;
      if (a > 0) {
        rgba[i] = Math.round(r / a);
        rgba[i + 1] = Math.round(g / a);
        rgba[i + 2] = Math.round(b / a);
      }
      rgba[i + 3] = Math.round((a / n) * 255);
    }
  }
  return encodePng(width, height, rgba);
}

let sourceCache = null;
function sourceImage() {
  if (!sourceCache) {
    const p = join(ROOT, SOURCE_REL);
    if (!existsSync(p)) throw new Error(`缺少高清图标源图 ${SOURCE_REL}`);
    sourceCache = decodePng(readFileSync(p));
  }
  return sourceCache;
}

/**
 * 从原图抠出水晶主体：透明底 + 冷银轮廓光 + 切面提亮。
 *
 * 原图是「黑曜石在深黑背景上」，主体与自身背景明度接近，缩到桌面尺寸后
 * 融成一团。这里用实测轮廓（顶点/肩/腰/底尖）做抗锯齿 mask 去掉深底，
 * 只保留水晶；再对内部切面做温和提亮，并沿外缘描一圈冷银轮廓光，
 * 使主体在任意桌面壁纸上都能脱离背景。切面光影仍全部来自原图。
 */
const CUTOUT_REL = 'build/ai-icon/icon-desktop-cutout.png';
// 归一化轮廓顶点（由源图亮度剖面实测：腰最宽 x≈0.205–0.797，底尖 y≈0.92）
const CUT_POLY = [
  [0.5, 0.025],
  [0.335, 0.215],
  [0.205, 0.605],
  [0.5, 0.935],
  [0.797, 0.605],
  [0.665, 0.215],
];
function inPolygon(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
/** 点到多边形各边的最短距离（归一化坐标），用于描轮廓光 */
function distToPolygon(px, py, poly) {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[j];
    const [bx, by] = poly[i];
    const t = clamp(
      ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2),
      0,
      1,
    );
    best = Math.min(best, Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay))));
  }
  return best;
}
/** 生成透明底工作源图：mask 抠图 + 切面提亮 + 冷银轮廓光 */
function prepareCutout() {
  const src = sourceImage();
  const n = src.width;
  const data = Buffer.alloc(n * n * 4);
  const sub = 4; // mask 超采样，边缘抗锯齿
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let inside = 0;
      for (let sy = 0; sy < sub; sy++) {
        for (let sx = 0; sx < sub; sx++) {
          const px = (x + (sx + 0.5) / sub) / n;
          const py = (y + (sy + 0.5) / sub) / n;
          if (inPolygon(px, py, CUT_POLY)) inside++;
        }
      }
      const cov = inside / (sub * sub);
      if (cov <= 0) continue;
      const i = (y * n + x) * 4;
      let r = src.data[i];
      let g = src.data[i + 1];
      let b = src.data[i + 2];
      const px = (x + 0.5) / n;
      const py = (y + 0.5) / n;
      const l = (r + g + b) / 3;
      // 暗部提亮：把 0–90 的切面抬到 26–120，保留高光不溢出
      const lift = l < 90 ? (90 - l) * 0.28 : 0;
      r = clamp(Math.round(r + lift), 0, 255);
      g = clamp(Math.round(g + lift), 0, 255);
      b = clamp(Math.round(b + lift), 0, 255);
      // 中心径向提亮：以圆环徽记为中心做平滑椭圆衰减，暗部优先。
      // 让中央暗区从深底中浮出，同时不洗掉切面高光与徽记银线细节。
      const cd = Math.hypot((px - 0.5) / 0.9, (py - 0.47) / 1.15);
      const CR = 0.27;
      if (cd < CR) {
        const t = 1 - cd / CR;
        const w = t * t * (3 - 2 * t); // smoothstep，避免圆形硬边
        const dark = 1 - Math.min(1, l / 120); // 越暗提得越多
        const boost = w * (14 + 34 * dark);
        r = clamp(Math.round(r + boost), 0, 255);
        g = clamp(Math.round(g + boost), 0, 255);
        b = clamp(Math.round(b + boost * 1.06), 0, 255); // 微冷偏移，保冷银质感
      }
      // 冷银轮廓光：距边缘 1.4% 内描边，越靠外越亮
      const d = distToPolygon(px, py, CUT_POLY);
      const rimW = 0.016;
      if (d < rimW) {
        const t = 1 - d / rimW;
        const a = t * t * 0.85;
        r = Math.round(r * (1 - a) + SILVER[0] * a);
        g = Math.round(g * (1 - a) + SILVER[1] * a);
        b = Math.round(b * (1 - a) + SILVER[2] * a);
      }
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = Math.round(cov * 255);
    }
  }
  // Unsharp 锐化：增强切面分界与银线，同时保持黑曜石质感。
  // 只在完全不透明的像素上做，边缘抗锯齿像素保持原样以免产生硬边光晕。
  const W3 = [1, 2, 1, 2, 4, 2, 1, 2, 1];
  const sharp = Buffer.from(data);
  const k = 0.42;
  for (let y = 1; y < n - 1; y++) {
    for (let x = 1; x < n - 1; x++) {
      const i = (y * n + x) * 4;
      if (data[i + 3] < 250) continue;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let j = 0; j < 9; j++) {
        const sx = x + (j % 3) - 1;
        const sy = y + Math.floor(j / 3) - 1;
        const si = (sy * n + sx) * 4;
        const w = W3[j];
        r += data[si] * w;
        g += data[si + 1] * w;
        b += data[si + 2] * w;
      }
      sharp[i] = clamp(Math.round(data[i] + k * (data[i] - r / 16)), 0, 255);
      sharp[i + 1] = clamp(Math.round(data[i + 1] + k * (data[i + 1] - g / 16)), 0, 255);
      sharp[i + 2] = clamp(Math.round(data[i + 2] + k * (data[i + 2] - b / 16)), 0, 255);
    }
  }
  return { width: n, height: n, data: sharp };
}
let cutoutCache = null;
function cutoutImage() {
  if (!cutoutCache) {
    const p = join(ROOT, CUTOUT_REL);
    cutoutCache = existsSync(p) ? decodePng(readFileSync(p)) : prepareCutout();
  }
  return cutoutCache;
}
/** 小尺寸修图：保留原图水晶，只把中心圆环徽记的银线补亮，避免缩小时 logo 消失 */
function retouchEmblem(rgba, size) {
  if (size > 56) return rgba;
  const cx = size * 0.5;
  const cy = size * 0.47;
  const radius = size * 0.055;
  const band = size <= 20 ? 0.9 : 0.7;
  const strength = size <= 20 ? 0.55 : 0.42;
  const sub = 3;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let cover = 0;
      for (let sy = 0; sy < sub; sy++) {
        for (let sx = 0; sx < sub; sx++) {
          const px = x + (sx + 0.5) / sub;
          const py = y + (sy + 0.5) / sub;
          const d = Math.abs(Math.hypot(px - cx, py - cy) - radius);
          if (d < band) cover += (band - d) / band;
        }
      }
      if (cover <= 0) continue;
      const a = (cover / (sub * sub)) * strength;
      const i = (y * size + x) * 4;
      rgba[i] = Math.round(rgba[i] * (1 - a) + SILVER[0] * a);
      rgba[i + 1] = Math.round(rgba[i + 1] * (1 - a) + SILVER[1] * a);
      rgba[i + 2] = Math.round(rgba[i + 2] * (1 - a) + SILVER[2] * a);
    }
  }
  return rgba;
}
function renderFromSource(size) {
  const src = cutoutImage();
  return encodePng(size, size, retouchEmblem(resample(src, size, size), size));
}
function renderFor(width, height, layout = 'square') {
  if (layout === 'wide') return renderProcedural(width, height, true);
  return renderFromSource(Math.min(width, height));
}

const OUTPUTS = [
  ['build/icon.png', 256, 256, 'square'],
  ['build/icon-hd.png', 512, 512, 'square'],
  // 起始页 logo / favicon 用：进包白名单 app/**/* 覆盖，打包版也能显示
  ['app/brand.png', 256, 256, 'square'],
  ['build/appx/StoreLogo.png', 50, 50, 'square'],
  ['build/appx/Square44x44Logo.png', 44, 44, 'square'],
  ['build/appx/Square150x150Logo.png', 150, 150, 'square'],
  ['build/appx/Wide310x150Logo.png', 310, 150, 'wide'],
];

const lum = (c) => c[0] + c[1] + c[2];
function samplePng(buf, nx, ny) {
  const img = decodePng(buf);
  const x = clamp(Math.round(nx * (img.width - 1)), 0, img.width - 1);
  const y = clamp(Math.round(ny * (img.height - 1)), 0, img.height - 1);
  const i = (y * img.width + x) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
}
function assertDesignContract() {
  if (!(SILVER[2] >= SILVER[1] && SILVER[1] >= SILVER[0]))
    throw new Error('配色被改动：冷银应保持 B≥G≥R 的冷色序');
  const src = sourceImage();
  if (src.width !== 1024 || src.height !== 1024)
    throw new Error(`${SOURCE_REL} 应为 1024×1024，实际 ${src.width}×${src.height}`);
  const cut = cutoutImage();
  if (cut.width !== 1024 || cut.height !== 1024)
    throw new Error(`透明底工作源图尺寸异常：${cut.width}×${cut.height}`);
  const corner = (cut.data[3] + cut.data[(1023 * 1024 + 1023) * 4 + 3]) / 2;
  if (corner > 8) throw new Error(`工作源图应透明底：角点 alpha=${corner}`);
  console.log(
    `  OK 设计契约：源图 ${src.width}×${src.height} · 透明底抠图 + 冷银轮廓光 + 切面提亮 · ≤56px 补亮徽记`,
  );
}
function assertRenderedIcon() {
  const p = join(ROOT, 'build/icon.png');
  if (!existsSync(p)) return;
  const buf = readFileSync(p);
  const corner = samplePng(buf, 0.02, 0.02);
  const left = samplePng(buf, 0.4, 0.25);
  const right = samplePng(buf, 0.6, 0.25);
  const rim = samplePng(buf, 0.207, 0.6);
  const inner = samplePng(buf, 0.3, 0.6);
  const center = samplePng(buf, 0.5, 0.47);
  const waist = samplePng(buf, 0.5, 0.68);
  if (corner[3] > 8) throw new Error(`成品应为透明底：角点 alpha=${corner[3]}`);
  if (!(lum(left) > lum(right) + 25))
    throw new Error(`成品立体感不足：左=${lum(left)} 右=${lum(right)}`);
  if (!(rim[3] > 120 && lum(rim) > lum(inner) + 20))
    throw new Error(`轮廓光不明显：缘=${lum(rim)}/a${rim[3]} 内=${lum(inner)}`);
  if (!(lum(center) > lum(waist) + 60))
    throw new Error(`中心提亮不足：中心=${lum(center)} 腰=${lum(waist)}`);
  console.log(
    `  OK 成品采样：透明角 a=${corner[3]} · 左=${lum(left)} 右=${lum(right)} · 轮廓=${lum(rim)} 内=${lum(inner)} · 中心=${lum(center)} 腰=${lum(waist)}`,
  );
}

function main() {
  assertDesignContract();
  if (!checkOnly) {
    const cut = prepareCutout();
    const p = join(ROOT, CUTOUT_REL);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, encodePng(cut.width, cut.height, cut.data));
    cutoutCache = cut;
    console.log(`  WRITE ${CUTOUT_REL} ${cut.width}×${cut.height}（透明底）`);
  }
  for (const [rel, w, h, layout] of OUTPUTS) {
    const p = join(ROOT, rel);
    if (checkOnly) {
      if (!existsSync(p)) throw new Error(`缺少图标 ${rel}`);
      const size = PNG_SIZE(readFileSync(p));
      if (size.width !== w || size.height !== h)
        throw new Error(`${rel} 尺寸应为 ${w}×${h}，实际 ${size.width}×${size.height}`);
      console.log(`  OK ${rel} ${w}×${h}`);
      continue;
    }
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, renderFor(w, h, layout));
    console.log(`  WRITE ${rel} ${w}×${h}`);
  }
  const icoPath = join(ROOT, 'build/icon.ico');
  if (checkOnly) {
    const ico = readFileSync(icoPath);
    if (ico.readUInt16LE(0) !== 0 || ico.readUInt16LE(2) !== 1)
      throw new Error('build/icon.ico 不是合法 ICON 文件');
    const count = ico.readUInt16LE(4);
    if (count < 6) throw new Error(`build/icon.ico 只有 ${count} 个尺寸条目`);
    console.log(`  OK build/icon.ico ${count} 个尺寸`);
  } else {
    const sizes = [16, 32, 48, 64, 128, 256];
    writeFileSync(icoPath, encodeIco(sizes.map((s) => ({ size: s, png: renderFor(s, s) }))));
    console.log(`  WRITE build/icon.ico ${sizes.join('/')}`);
  }
  if (checkOnly) assertRenderedIcon();
}

try {
  main();
  console.log(`[icons:check] ${checkOnly ? '校验' : '生成'}完成`);
} catch (err) {
  console.error(`[icons:check] 失败：${err.message}`);
  process.exit(1);
}
