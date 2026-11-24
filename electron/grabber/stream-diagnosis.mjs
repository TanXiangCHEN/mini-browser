/**
 * 整片拷贝失败诊断 + 视频地址新鲜度（纯函数，供主进程与自检共用）。
 *
 * 真实故障（2026-11-16 14:54）：下载面板里一条失败记录只显示
 *   「未收到任何数据（0 B）：多为防盗链 / 签名过期 / 站点拦截…」
 * 这段文字是渲染层对「旧记录没有 note」的兜底猜测，并不是服务器返回的真实原因。
 * 用户按它去排查只会反复重试，无法知道到底是 403 防盗链、404 签名过期、
 * 429 限流，还是选中的候选根本不是视频分片。
 *
 * 这里把主进程能拿到的结构化信息（HTTP 状态、Content-Type、错误文本、阶段）
 * 翻译成中文原因 + 一条可操作的下一步，随失败事件一起发给 UI。
 * 不解密 AES-128 / DRM，不抓取站点内容，只做软件层面的原因解释。
 */
export const STREAM_STALE_MS = 3 * 60 * 1000;

const KIND_LABEL = {
  blocked: "防盗链 / 拒绝访问",
  expired: "地址过期",
  limited: "站点限流",
  server: "视频服务器故障",
  notmedia: "不是视频数据",
  encrypted: "加密内容",
  empty: "空响应",
  timeout: "请求超时",
  blockedclient: "浏览器网络栈拦截",
  network: "网络错误",
  unknown: "未知原因",
};

/** 最近一次观察到视频地址距今多久，超过阈值就认为带签名的地址大概率已失效 */
export function describeFreshness(ts, now = Date.now()) {
  const t = Number(ts) || 0;
  if (t <= 0) return { seconds: 0, stale: false, label: "未知" };
  const ageMs = Math.max(0, now - t);
  const seconds = Math.round(ageMs / 1000);
  const minutes = Math.floor(seconds / 60);
  return {
    seconds,
    // 直接按毫秒判定：先取整成秒会把 179.999s 四舍五入成 180s，误报「已过期」。
    stale: ageMs >= STREAM_STALE_MS,
    label: seconds < 60 ? `${seconds} 秒前` : `${minutes} 分钟前`,
  };
}

/** 从任意 Error / 字符串里提取 HTTP 状态码（Node 兜底通道只把状态写进 message） */
export function httpStatusOf(err) {
  const direct = Number(err?.status) || 0;
  if (direct >= 100) return direct;
  const m = /\bHTTP\s+(\d{3})\b/i.exec(String(err?.message ?? err ?? ""));
  return m ? Number(m[1]) : 0;
}

const REFRESH_HINT =
  "保持当前标签页不刷新、不跳转，重新播放视频 3~5 秒后立即点虚线框重试；" +
  "分片地址带时效签名，隔几分钟再操作就会失效。";

/**
 * 把一次整片拷贝失败翻译成人能看懂、且知道下一步做什么的原因。
 * @param {Error|string} err 原始错误
 * @param {{host?:string, stage?:string}} info 脱敏后的 host 与阶段
 * @returns {{code:string, kind:string, note:string, hint:string, status:number, stage:string, retryable:boolean}}
 */
export function classifyStreamFailure(err, info = {}) {
  const raw = String(err?.message ?? err ?? "").trim();
  const status = httpStatusOf(err);
  const contentType = String(err?.contentType || "").toLowerCase();
  const stage = String(err?.stage || info.stage || "整片拷贝").slice(0, 40);
  const keyStage = /密钥/.test(stage);
  const host = String(info.host || "")
    .replace(/[\r\n]/g, "")
    .slice(0, 80);
  const where = host ? `（${host}）` : "";

  let code = "unknown";
  let note = "";
  let hint = "请重新播放视频、等画面开始缓冲几秒后再点虚线框，并选带 TS / fMP4 标注的候选。";
  let retryable = true;

  if (keyStage && (status === 401 || status === 403 || status === 404 || status === 410)) {
    // 密钥接口比分片地址更容易过期：单独说明，别让用户以为是「防盗链挡了视频」。
    code = status === 404 || status === 410 ? "expired" : "blocked";
    note =
      `清单里的 HLS 解密密钥取不到${where}（HTTP ${status}）：${raw.slice(0, 160)}。` +
      "密钥通常带来源页校验或时效签名，没有密钥就无法还原加密分片。";
    hint =
      "保持播放页不刷新、不跳转，重新播放视频 3~5 秒后立即点虚线框重试，让站点重新下发清单与密钥。";
  } else if (keyStage && /密钥|16 字节/.test(raw)) {
    code = "notmedia";
    note =
      `HLS 解密密钥不可用${where}：${raw.slice(0, 200)}。` +
      "为避免把密文写成打不开的 .mp4，本次没有落盘。";
    hint = "重新播放视频后重试；若站点使用了非标准密钥格式，请改用支持该协议的外部工具。";
    retryable = false;
  } else if (status === 401 || status === 403) {
    code = "blocked";
    note =
      `站点拒绝了视频分片请求${where}（HTTP ${status}：防盗链 / 签名校验未通过）。` +
      "这通常是因为地址已过期，或请求头里的来源页与当前播放页不一致。";
    hint = REFRESH_HINT;
  } else if (status === 404 || status === 410) {
    code = "expired";
    note =
      `视频分片地址已失效${where}（HTTP ${status}：签名过期 / 文件已清理）。` +
      "候选列表里保留的是之前播放时嗅探到的地址，不能隔几分钟再用。";
    hint = REFRESH_HINT;
  } else if (status === 429) {
    code = "limited";
    note = `站点对下载请求限流${where}（HTTP 429）。短时间并发拉分片会被 CDN 拒绝。`;
    hint = "等 1~2 分钟再试，或在页面上切换一下清晰度后重新播放，让站点下发新地址。";
  } else if (status >= 500) {
    code = "server";
    note = `视频服务器返回 HTTP ${status}${where}，属于服务端故障。`;
    hint = "稍后重试；若一直如此，换个清晰度或换一个 CDN 节点再播放几秒。";
  } else if (
    /只有图片|非视频地址|不是视频分片|不是视频数据|拼接结果|返回的是|网页|错误页/.test(raw) ||
    /text\/html|application\/json/i.test(contentType)
  ) {
    // 顺序要紧：这条必须排在「加密」之前。
    // 真实故障（2026-11-22）：「只有图片 / 清单 / 字幕」那条错误文案尾部带了
    // 「（DRM / 未知加密内容不解密）」这句免责说明，被下面 /AES-128|DRM|加密/ 抢先匹配，
    // 诊断面板显示成「加密内容」，把用户引向「本工具不解密，去用 yt-dlp」的错误方向。
    // 真正的加密失败（"该 HLS 使用了未知的加密方式" / "SAMPLE-AES / DRM 加密"）不含
    // 这些词，仍会落到下面的 encrypted 分支。
    code = "notmedia";
    note =
      `服务器返回的不是可拼接的视频分片${where}：${raw.slice(0, 220)}。` +
      "为避免生成打不开的 .mp4，本次没有落盘任何文件（0 B）。";
    hint =
      "先让视频真正播放并缓冲几秒，再点虚线框选带 TS / fMP4 标注的分片组；" +
      "若站点用图片序列播放或内容已加密，本工具无法转成视频。";
    retryable = false;
  } else if (/AES-128|DRM|加密/.test(raw)) {
    code = "encrypted";
    note = `${raw.slice(0, 220)}`;
    hint = "本工具不解密加密内容，请改用 yt-dlp / ffmpeg 等支持密钥的工具。";
    retryable = false;
  } else if (/空响应|ERR_EMPTY_RESPONSE|没有返回任何数据|服务器未返回任何数据/.test(raw)) {
    code = "empty";
    note = `服务器没有返回任何字节${where}（0 B），常见于防盗链拦截或地址过期。`;
    hint = REFRESH_HINT;
  } else if (/超时|timeout|停滞|长时间没有响应|长时间没有返回/.test(raw)) {
    code = "timeout";
    note = `请求超时或长时间没有新字节${where}：${raw.slice(0, 180)}`;
    hint = "检查网络后重新播放视频再试；长视频请保持页面在前台，不要中途切走。";
  } else if (/ERR_BLOCKED_BY_CLIENT/.test(raw)) {
    code = "blockedclient";
    note = `浏览器网络栈拦截了该媒体请求${where}，已自动切换下载通道仍失败。`;
    hint = "关闭可能拦截媒体请求的扩展 / 代理规则，重新播放视频后再试。";
  } else if (/ECONN|ENOTFOUND|ERR_CONNECTION|socket hang up|网络/.test(raw)) {
    code = "network";
    note = `连接视频服务器失败${where}：${raw.slice(0, 180)}`;
    hint = "检查网络或代理设置，重新播放视频后再试。";
  } else {
    code = "unknown";
    note = `整片拷贝失败${where}：${raw.slice(0, 220) || "未返回错误说明"}`;
  }

  return {
    code,
    kind: KIND_LABEL[code] || KIND_LABEL.unknown,
    note: `${note} ${hint}`.trim(),
    hint,
    status,
    stage,
    retryable,
  };
}

/** 下载面板里那一行小字：只放结构化标签，具体原因与建议已在 note 里 */
export function formatDiagnosis(diag) {
  if (!diag || typeof diag !== "object") return "";
  const bits = [`类型：${diag.kind || KIND_LABEL.unknown}`];
  if (diag.stage) bits.push(`阶段：${diag.stage}`);
  if (diag.status) bits.push(`HTTP ${diag.status}`);
  return bits.join(" · ");
}
