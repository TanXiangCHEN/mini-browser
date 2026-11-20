/**
 * 标准 HLS AES-128 解密（纯函数，主进程与自检共用）。
 *
 * 这不是「绕过加密」：#EXT-X-KEY 里的密钥是服务器主动下发给播放器的，
 * 播放器不解密就播不了。这里只是让下载器具备播放器本来就有的协议能力，
 * 密钥请求沿用播放页的会话头（Cookie / Referer / Origin / UA），不伪造鉴权、
 * 不破解许可证、不针对任何站点定制取流逻辑。
 *
 * 明确边界：
 *   - 支持 METHOD=AES-128 的整片 CBC 加密（TS 分片）；
 *   - 不支持 SAMPLE-AES / Widevine / PlayReady / FairPlay / DASH cenc（DRM），
 *     这类需要许可证与 CDM 私钥， parseHls 会标为 drm 并在主进程明确拒绝；
 *   - 加密的 fMP4 初始化段（EXT-X-MAP）暂不处理，避免产出打不开的文件。
 */
import { createDecipheriv } from "node:crypto";

export const AES128_KEY_BYTES = 16;
const BLOCK = 16;

/** 只有标准 AES-128 属于本模块范围 */
export function isStandardAes128(method) {
  return (
    String(method || "")
      .trim()
      .toUpperCase() === "AES-128"
  );
}

/** 密钥必须是 16 字节；错误页 / 空响应不能当密钥用 */
export function assertAes128Key(buffer) {
  const b = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (b.length !== AES128_KEY_BYTES) {
    throw new Error(
      `HLS 解密密钥应为 ${AES128_KEY_BYTES} 字节，实际 ${b.length} 字节` +
        "（密钥接口可能返回了错误页或需要登录）",
    );
  }
  return b;
}

/**
 * IV 生成：清单里写了 IV=0x... 就用它；没写则按 HLS 规范用该分片的
 * media sequence（128 位大端整数），不能拿数组下标凑数。
 */
export function aesIvBuffer(ivText, sequence = 0) {
  const s = String(ivText || "").trim();
  if (/^0x[0-9a-f]+$/i.test(s)) {
    const hex = s.slice(2).padStart(32, "0");
    if (hex.length !== 32) throw new Error("HLS KEY 的 IV 不是 16 字节");
    return Buffer.from(hex, "hex");
  }
  const n = Math.max(0, Math.floor(Number(sequence) || 0));
  const out = Buffer.alloc(BLOCK);
  let x = BigInt(n);
  for (let i = BLOCK - 1; i >= 0; i--) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
}

/** 解密单个分片；任何异常都转成可读原因，不让密文落成 .mp4 */
export function decryptAes128Segment(buffer, key, ivText, sequence = 0) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (!buf.length) throw new Error("加密分片是空响应");
  if (buf.length % BLOCK !== 0) {
    throw new Error(
      `加密分片长度 ${buf.length} 不是 ${BLOCK} 的倍数，无法按 AES-128-CBC 解密` +
        "（可能不是加密分片，或分片被截断）",
    );
  }
  const k = assertAes128Key(key);
  const iv = aesIvBuffer(ivText, sequence);
  try {
    const d = createDecipheriv("aes-128-cbc", k, iv);
    d.setAutoPadding(true);
    return Buffer.concat([d.update(buf), d.final()]);
  } catch (err) {
    throw new Error(
      `AES-128 解密失败：${String(err?.message || err)}` +
        "（密钥或 IV 与分片不匹配，常见原因是清单里的密钥已轮换）",
    );
  }
}

/**
 * 把 parseHls 的分片整理成「URL → 密钥信息」计划。
 * 用 URL 而不是数组下标做键：orderSegments 会把 init 段插到最前面。
 */
export function aesSegmentPlan(segments) {
  const byUrl = new Map();
  const keyUris = [];
  for (const s of Array.isArray(segments) ? segments : []) {
    if (!s || !s.url || !isStandardAes128(s.method) || !s.key) continue;
    const info = {
      keyUri: String(s.key),
      iv: String(s.iv || ""),
      sequence: Number(s.sequence) || 0,
    };
    byUrl.set(String(s.url), info);
    if (!keyUris.includes(info.keyUri)) keyUris.push(info.keyUri);
  }
  return { byUrl, keyUris, size: byUrl.size };
}
