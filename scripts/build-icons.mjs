/**
 * W2 · 从项目品牌色生成商店 / 桌面图标（零外部依赖）。
 *
 * 设计源：app.css 的 --bg (#0b0e13) 与 --accent (#4da3ff) / --accent-2 (#2ee6b6)。
 * 图形是「折叠的浏览器页角 + 加速箭头」的抽象标记：深墨底、蓝色主形、青绿点缀，
 * 在 44×44 的商店小图标下仍能辨清轮廓。
 *
 * 产出：
 *   build/icon.png                     256×256（electron-builder NSIS / 通用）
 *   build/icon.ico                     多尺寸 ICO（16/32/48/64/128/256，内嵌 PNG）
 *   build/appx/StoreLogo.png           50×50
 *   build/appx/Square44x44Logo.png     44×44
 *   build/appx/Square150x150Logo.png   150×150
 *   build/appx/Wide310x150Logo.png     310×150
 *
 * 用法：node scripts/build-icons.mjs [--check]
 *   --check 只校验现有文件存在、尺寸正确，不重写。
 */
import { deflateSync } from 'node:zlib';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SS = 4; // 超采样倍率：子像素级判定 + 平均，得到平滑边缘
const checkOnly = process.argv.includes('--check');

// ---- 极简 PNG 编码器（RGBA8 / filter 0 / zlib）----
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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
function encodeIco(entries) {
  const count = entries.length;
  const head = Buffer.alloc(6 + 16 * count);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2); // type: icon
  head.writeUInt16LE(count, 4);
  let offset = head.length;
  for (let i = 0; i < count; i++) {
    const { size, png } = entries[i];
    const e = 6 + 16 * i;
    head[e] = size >= 256 ? 0 : size;
    head[e + 1] = size >= 256 ? 0 : size;
    head[e + 2] = 0;
    head[e + 3] = 0;
    head.writeUInt16LE(1, e + 4); // planes
    head.writeUInt16LE(32, e + 6); // bit count
    head.writeUInt32LE(png.length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += png.length;
  }
  return Buffer.concat([head, ...entries.map((e) => e.png)]);
}

// ---- 几何与颜色 ----
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const hex = (s) => [
  parseInt(s.slice(1, 3), 16),
  parseInt(s.slice(3, 5), 16),
  parseInt(s.slice(5, 7), 16),
];
const BG_TOP = hex('#131c2b');
const BG_BOTTOM = hex('#080b10');
const BLUE = hex('#4da3ff');
const CYAN = hex('#2ee6b6');
const LIGHT = hex('#e8f3ff');

/** 点到圆角矩形边界的有符号距离（负=内部） */
function sdRoundRect(px, py, x0, y0, x1, y1, r) {
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const hx = (x1 - x0) / 2 - r;
  const hy = (y1 - y0) / 2 - r;
  const qx = Math.abs(px - cx) - hx;
  const qy = Math.abs(py - cy) - hy;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
/** 点到线段（胶囊）的有符号距离 */
function sdCapsule(px, py, ax, ay, bx, by, halfWidth) {
  const vx = bx - ax;
  const vy = by - ay;
  const t = clamp(((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy), 0, 1);
  return Math.hypot(px - ax - t * vx, py - ay - t * vy) - halfWidth;
}
/** 子采样二值判定（SS×SS 超采样自然产生抗锯齿），d<0 表示落在形状内部 */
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

/**
 * 归一化坐标下的图形（u,v ∈ [0,1]）。
 * layout='wide' 时把主形缩到左侧方形区，右侧补三条递减横线，避免拉伸变形。
 */
function pixel(u, v, mainBox, wide) {
  let out = [0, 0, 0, 0];

  // 背景：整幅深墨渐变 + 圆角（方形版圆角大，宽幅版圆角小）
  const corner = wide ? 0.09 : 0.22;
  const bg = sdRoundRect(u, v, 0, 0, 1, 1, corner);
  if (bg > 0.02) return out;
  const bgColor = mix(BG_TOP, BG_BOTTOM, clamp(u * 0.35 + v * 0.65, 0, 1));
  out = over(out, bgColor, coverage(bg));

  // 宽幅版右侧三条递减线（历史 / 标签意象）：用整幅 u,v，必须在 mainBox 裁剪之前画
  if (wide) {
    const bars = [
      [0.74, 0.36, 0.94, 0.36],
      [0.74, 0.5, 0.89, 0.5],
      [0.74, 0.64, 0.84, 0.64],
    ];
    for (const [ax, ay, bx, by] of bars) {
      out = over(out, LIGHT, coverage(sdCapsule(u, v, ax, ay, bx, by, 0.016)) * 0.8);
    }
  }

  // 把主形映射到 mainBox
  const [x0, y0, x1, y1] = mainBox;
  const nx = (u - x0) / (x1 - x0);
  const ny = (v - y0) / (y1 - y0);
  if (nx < -0.05 || nx > 1.05 || ny < -0.05 || ny > 1.05) return out;

  // 主形：三折「页角 / 箭头」，蓝 → 青渐变
  const segs = [
    [0.26, 0.68, 0.4, 0.34],
    [0.4, 0.34, 0.58, 0.68],
    [0.58, 0.68, 0.76, 0.32],
  ];
  let markAlpha = 0;
  let markColor = BLUE;
  for (const [ax, ay, bx, by] of segs) {
    const c = coverage(sdCapsule(nx, ny, ax, ay, bx, by, 0.046));
    if (c > markAlpha) {
      markAlpha = c;
      markColor = mix(BLUE, CYAN, clamp((ax + bx) / 2, 0, 1));
    }
  }
  out = over(out, markColor, markAlpha);

  // 底部速度线：呼应 UI 的青绿点缀
  const line = coverage(sdCapsule(nx, ny, 0.26, 0.86, 0.76, 0.86, 0.014));
  out = over(out, CYAN, line * 0.95);
  return out;
}

/** 渲染一张 PNG：为每个输出像素做 SS×SS 子采样并平均 */
function render(width, height, layout = 'square') {
  const rgba = Buffer.alloc(width * height * 4);
  const wide = layout === 'wide';
  // 主形区域：方形图标几乎铺满；宽幅图标限制在左侧正方形内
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
          const p = pixel(u, v, mainBox, wide);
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

const PNG_SIZE = (buf) => ({
  width: buf.readUInt32BE(16),
  height: buf.readUInt32BE(20),
});

const OUTPUTS = [
  ['build/icon.png', 256, 256, 'square'],
  ['build/appx/StoreLogo.png', 50, 50, 'square'],
  ['build/appx/Square44x44Logo.png', 44, 44, 'square'],
  ['build/appx/Square150x150Logo.png', 150, 150, 'square'],
  ['build/appx/Wide310x150Logo.png', 310, 150, 'wide'],
];

function main() {
  for (const [rel, w, h] of OUTPUTS) {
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
    writeFileSync(p, render(w, h, rel.includes('Wide') ? 'wide' : 'square'));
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
    writeFileSync(icoPath, encodeIco(sizes.map((s) => ({ size: s, png: render(s, s, 'square') }))));
    console.log(`  WRITE build/icon.ico ${sizes.join('/')}`);
  }
}

try {
  main();
  console.log(`[icons:check] ${checkOnly ? '校验' : '生成'}完成`);
} catch (err) {
  console.error(`[icons:check] 失败：${err.message}`);
  process.exit(1);
}
