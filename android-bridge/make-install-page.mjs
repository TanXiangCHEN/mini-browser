#!/usr/bin/env node
/**
 * 生成 Mini Browser 安卓版「安装中心」页面。
 * - 自动检测当前局域网 IP（优先 WLAN / Wi-Fi，排除虚拟网卡）
 * - 生成指向 APK 的矢量二维码并内嵌（页面自包含）
 * - IP 变化后重跑本脚本即可刷新二维码
 *
 * 依赖：qrcode（npm i qrcode）
 * 用法：node android-bridge/make-install-page.mjs [端口]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const QRCode = require('qrcode');

const WORKSPACE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(WORKSPACE, 'android-dist');
const PORT = Number(process.argv[2] || 8899);
const APK = 'minibrowser-v0.1.17-recall-drag.apk';
const SHA = 'b5701bd78294173b0450e71420cb023afc8dfd7e0f1187817b390c9f945fad22';

// 选局域网 IP：优先 WLAN/Wi-Fi/以太网卡，排除 VMware 等虚拟网卡
function pickLanIP() {
  const candidates = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const virtual = /vmware|vmnet|virtual|vethernet|hyper-v|loopback/i.test(name);
      const priority = /wlan|wi-fi|wifi|ethernet|^eth/i.test(name) ? 0 : 1;
      candidates.push({ ip: a.address, name, virtual, priority });
    }
  }
  const real = candidates.filter((c) => !c.virtual).sort((a, b) => a.priority - b.priority);
  const chosen = real[0] || candidates[0];
  if (!chosen) throw new Error('未找到局域网 IP，请确认已连接 WiFi');
  return chosen;
}

const nic = pickLanIP();
const apkUrl = `http://${nic.ip}:${PORT}/${APK}`;
const pageUrl = `http://${nic.ip}:${PORT}/`;
const qrSvg = await QRCode.toString(apkUrl, {
  type: 'svg',
  margin: 1,
  width: 220,
  errorCorrectionLevel: 'M',
  color: { dark: '#111827', light: '#ffffff' },
});

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>安装 Mini Browser 安卓版</title>
<style>
  :root{
    --bg:#f7f8fa; --card:#ffffff; --ink:#111827; --sub:#6b7280;
    --line:#e5e7eb; --brand:#2563eb; --brand-ink:#ffffff; --ok:#059669;
  }
  *{box-sizing:border-box;margin:0;padding:0}
  body{
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
    background:var(--bg);color:var(--ink);line-height:1.6;
    padding:28px 16px 60px;display:flex;justify-content:center;
  }
  .wrap{width:100%;max-width:520px}
  .hero{text-align:center;margin-bottom:22px}
  .badge{
    display:inline-block;font-size:12px;letter-spacing:.4px;color:var(--brand);
    background:#eff6ff;border:1px solid #dbeafe;border-radius:999px;padding:3px 12px;margin-bottom:12px;
  }
  h1{font-size:26px;font-weight:700;letter-spacing:-.5px}
  .hero p{color:var(--sub);font-size:14px;margin-top:6px}
  .card{
    background:var(--card);border:1px solid var(--line);border-radius:18px;
    padding:22px;margin-bottom:16px;box-shadow:0 1px 2px rgba(0,0,0,.03);
  }
  .qr-wrap{display:flex;flex-direction:column;align-items:center;gap:12px}
  .qr-box{
    background:#fff;border:1px solid var(--line);border-radius:14px;
    padding:14px;line-height:0;
  }
  .qr-box svg{width:200px;height:200px;display:block}
  .qr-tip{font-size:13px;color:var(--sub);text-align:center}
  .qr-tip b{color:var(--ink)}
  .btn{
    display:block;width:100%;text-align:center;text-decoration:none;
    background:var(--brand);color:var(--brand-ink);font-weight:600;font-size:16px;
    padding:14px;border-radius:12px;border:0;cursor:pointer;
  }
  .btn:active{transform:translateY(1px)}
  .url{
    margin-top:12px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;
    font-size:12px;color:var(--sub);word-break:break-all;text-align:center;
    background:#f9fafb;border:1px dashed var(--line);border-radius:8px;padding:8px 10px;
  }
  h2{font-size:15px;font-weight:650;margin-bottom:12px;display:flex;align-items:center;gap:8px}
  .num{
    display:inline-flex;width:22px;height:22px;align-items:center;justify-content:center;
    background:#eff6ff;color:var(--brand);border-radius:6px;font-size:12px;font-weight:700;
  }
  ol{list-style:none;counter-reset:s}
  ol li{position:relative;padding-left:30px;margin-bottom:12px;font-size:14px;color:#374151}
  ol li::before{
    counter-increment:s;content:counter(s);position:absolute;left:0;top:1px;
    width:20px;height:20px;background:#f3f4f6;border-radius:50%;
    display:flex;align-items:center;justify-content:center;font-size:12px;color:var(--sub);font-weight:600;
  }
  .warn{
    background:#fffbeb;border:1px solid #fde68a;border-radius:12px;
    padding:12px 14px;font-size:13px;color:#92400e;
  }
  .meta{font-size:12px;color:var(--sub);display:grid;grid-template-columns:auto 1fr;gap:6px 14px}
  .meta dt{color:#9ca3af}
  .meta dd{font-family:ui-monospace,Consolas,monospace;word-break:break-all}
  .foot{text-align:center;color:#9ca3af;font-size:12px;margin-top:24px}
  @media(max-width:380px){.qr-box svg{width:170px;height:170px}}
</style>
</head>
<body>
<div class="wrap">
  <div class="hero">
    <span class="badge">ANDROID · v0.1.17</span>
    <h1>Mini Browser 安卓版</h1>
    <p>基于 Capacitor 7 的手机端浏览器 · 原生 WebView 承载</p>
  </div>

  <div class="card">
    <div class="qr-wrap">
      <div class="qr-box">${qrSvg}</div>
      <div class="qr-tip">用手机相机或微信<b>扫一扫</b>，直接下载安装包</div>
    </div>
    <div class="url">${apkUrl}</div>
    <div style="height:12px"></div>
    <a class="btn" href="${APK}">📥 点击直接下载 APK</a>
  </div>

  <div class="card">
    <h2><span class="num">1</span>安装步骤</h2>
    <ol>
      <li>扫码或点击上方按钮，下载APK文件（约4.3MB）。</li>
      <li>打开下载的文件，系统可能提示「禁止安装未知来源应用」。</li>
      <li>进入「设置 → 安全 / 隐私 → 安装未知应用」，允许浏览器或文件管理器安装。</li>
      <li>点击「安装」，完成后桌面出现「Mini Browser Stage 0」图标即可打开。</li>
    </ol>
  </div>

  <div class="card">
    <h2><span class="num">🧲</span>拷贝图片 / 视频</h2>
    <ol>
      <li>打开任意网页，点底部工具栏的 <b>🧲 资源拷贝</b> 按钮（首次会自动开启）。</li>
      <li>页面里的图片 / 视频会被自动识别，出现在拷贝面板的「拷贝记录」里。</li>
      <li>点记录上的 <b>打开 / 文件夹 / 清除</b> 管理已保存文件；保存位置：
        <code>Download/MiniBrowser</code>。</li>
    </ol>
    <div class="warn" style="margin-top:10px">
      首次安装需在 设置 → 应用 → Mini Browser → 权限 里允许「文件 / 存储」，
      否则下载无法写入公共目录。
    </div>
  </div>

  <div class="card">
    <h2><span class="num">!</span>注意</h2>
    <div class="warn">
      这是 debug 签名的开发版本，用于功能验证。<br>
      手机与电脑需在<b>同一网络</b>下才能扫码下载；服务停止后二维码失效，重新运行 <code>serve.mjs</code> 即可。<br>
      <b>不要在手机输入 127.0.0.1 或 localhost</b>，那指的是手机自己。若同一 WiFi 仍打不开，
      请开手机热点让电脑连接，再重新双击「一键启动.bat」刷新二维码。<br>
      网络自检：手机浏览器打开 <code>http://${nic.ip}:${PORT}/health</code>，能看到 JSON 表示已连通。
    </div>
  </div>

  <div class="card">
    <h2><span class="num">×</span>卸载方式</h2>
    <ol>
      <li><b>桌面图标</b>：长按「Mini Browser Stage 0」图标 → 卸载 / 拖到「卸载」区。</li>
      <li><b>系统设置</b>：设置 → 应用管理 → Mini Browser Stage 0 → 卸载。</li>
      <li><b>adb</b>（需开启 USB 调试）：<code>adb uninstall app.minibrowser.stage0</code>。</li>
    </ol>
    <div class="warn" style="margin-top:10px">
      卸载不会自动删除 Download/MiniBrowser 里已拷贝的文件，如需清理请手动删除该文件夹。
    </div>
  </div>

  <div class="card">
    <h2><span class="num">✓</span>文件信息</h2>
    <dl class="meta">
      <dt>文件名</dt><dd>${APK}</dd>
      <dt>版本</dt><dd>0.1.17-recall-drag (versionCode 18)</dd>
      <dt>包名</dt><dd>app.minibrowser.stage0</dd>
      <dt>最低系统</dt><dd>Android 6.0 (API 23)</dd>
      <dt>SHA-256</dt><dd>${SHA}</dd>
    </dl>
  </div>

  <div class="foot">安装中心地址：${pageUrl}</div>
</div>
</body>
</html>
`;

fs.writeFileSync(path.join(DIST, 'index.html'), html, 'utf8');
console.log('安装中心页已生成：android-dist/index.html');
console.log(`  局域网 IP : ${nic.ip} (${nic.name})`);
console.log(`PHONE_URL=${pageUrl}`);
console.log(`  APK 地址  : ${apkUrl}`);
console.log('  IP 变化后重跑：node android-bridge/make-install-page.mjs [端口]');
