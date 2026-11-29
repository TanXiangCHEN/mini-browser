/**
 * DRM（EME）识别纯函数 —— 工作流一 D1
 *
 * 职责：给定 requestMediaKeySystemAccess 的 keySystem 字符串，判定「这次 reject
 * 是不是一堵 DRM 墙」，并生成解释卡文案。只做分类与文案，不做通知时机决策。
 *
 * 判定规则（顺序敏感）：
 *   1. 空值 / 非字符串 → false（防御：调用方传来什么都不许抛）；
 *   2. ClearKey 各变体 → false。Chromium 原生支持 ClearKey，
 *      它的 reject 是站点自身问题，弹卡会骚扰正常站点；
 *   3. 已知 DRM 家族（Widevine / PlayReady / FairPlay / ...）→ true，附厂商名；
 *   4. 其余非 ClearKey 体系 → true：EME 存在即 DRM，任何未知体系的 reject
 *      都意味着「本浏览器播不了受保护内容」，文案退化为通用表述。
 *
 * 【D2/D3 注意】站点普遍先探测 EME 支持再决定是否走 DRM 播放，
 * 探测性 reject ≠ 播放失败。通知时机（是否关联页面媒体元素、按 origin
 * 去重与「不再提示」记忆）在 D2/D3 处理，本模块刻意不涉及。
 *
 * 纯函数挂在 module.exports 上供 Node 自检直接 require（同 content-preload.cjs 惯例）。
 */

'use strict';

/**
 * 已知 DRM 家族：prefix 匹配按「点边界」判定（com.widevinescam 不算 Widevine）。
 * label 用于卡片文案；未知家族 label 为 null，文案退化为通用表述。
 */
const KNOWN_DRM = [
  { prefix: 'com.widevine', label: 'Widevine' },
  { prefix: 'com.microsoft.playready', label: 'PlayReady' },
  { prefix: 'com.chromecast.playready', label: 'PlayReady' },
  { prefix: 'com.apple.fps', label: 'FairPlay' },
  { prefix: 'com.apple.streamingkeydelivery', label: 'FairPlay' },
  { prefix: 'com.adobe.primetime', label: 'Adobe Primetime' },
  { prefix: 'com.adobe.access', label: 'Adobe Primetime' },
  { prefix: 'org.marlin', label: 'Marlin' },
  { prefix: 'com.huawei.wiseplay', label: 'WisePlay' },
  { prefix: 'com.verimatrix.vcas', label: 'Verimatrix VCAS' },
  { prefix: 'com.nagra', label: 'Nagra' },
];

/** 规范化：非字符串 / 空串 → '' */
function normalize(keySystem) {
  if (typeof keySystem !== 'string') return '';
  return keySystem.trim().toLowerCase();
}

/** 前缀 + 点边界匹配 */
function matchFamily(ks) {
  for (const fam of KNOWN_DRM) {
    if (ks === fam.prefix || ks.startsWith(fam.prefix + '.')) return fam;
  }
  return null;
}

/**
 * 这次 EME reject 是不是一堵 DRM 墙。
 * ClearKey 一律 false；其余任何非空体系（含未知）一律 true。
 */
function isDrmKeySystem(keySystem) {
  const ks = normalize(keySystem);
  if (!ks) return false;
  if (ks.includes('clearkey')) return false;
  return true;
}

/**
 * 已知 DRM 家族的人类可读名；ClearKey / 空值 / 未知体系 → null。
 */
function drmVendorLabel(keySystem) {
  const ks = normalize(keySystem);
  if (!ks || ks.includes('clearkey')) return null;
  const fam = matchFamily(ks);
  return fam ? fam.label : null;
}

/**
 * 解释卡文案。返回原始字符串，**不做 HTML 转义**——转义是 UI 渲染层的职责
 * （app.js 渲染一律走 escapeHtml，与既有卡片同一约定）。
 */
function drmCardText(keySystem) {
  const raw = typeof keySystem === 'string' ? keySystem.trim() : '';
  const vendor = drmVendorLabel(keySystem);
  const title = '此内容受 DRM 保护，本浏览器无法播放';
  const body = vendor
    ? '站点请求了 ' +
      vendor +
      ' 版权保护（' +
      raw +
      '）。本浏览器基于官方 Electron 构建，未集成 ' +
      vendor +
      ' 解密模块（CDM），无法播放受保护内容。国内主流站点不受影响；Netflix 等受保护内容请改用系统浏览器。'
    : '站点请求了数字版权保护（' +
      (raw || '未知体系') +
      '）。本浏览器基于官方 Electron 构建，未集成相应解密模块（CDM），无法播放受保护内容。国内主流站点不受影响；Netflix 等受保护内容请改用系统浏览器。';
  return { title, body };
}

module.exports = {
  isDrmKeySystem,
  drmVendorLabel,
  drmCardText,
};
