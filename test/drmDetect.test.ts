import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

/**
 * DRM（EME）识别纯函数契约 —— 工作流一 D1。
 *
 * 三条必须守住的性质：
 *   1. Widevine / PlayReady / FairPlay 各子版本串（含大小写变形）一律识别为 DRM；
 *   2. ClearKey 各变体一律不触发——Chromium 原生支持，弹卡即误报；
 *   3. 厂商标签必须按点边界匹配：'com.widevinescam' 这类相似串不得误标 Widevine。
 */
const require = createRequire(import.meta.url);
const { isDrmKeySystem, drmVendorLabel, drmCardText } = require('../electron/drm/detect.cjs') as {
  isDrmKeySystem: (ks: unknown) => boolean;
  drmVendorLabel: (ks: unknown) => string | null;
  drmCardText: (ks: unknown) => { title: string; body: string };
};

describe('isDrmKeySystem', () => {
  it('Widevine 各子版本串全部识别', () => {
    for (const ks of [
      'com.widevine.alpha',
      'com.widevine.beta',
      'com.widevine',
      'com.widevine.alpha.experiment',
      'com.widevine.beta.experiment',
      'COM.WIDEVINE.ALPHA',
      '  com.widevine.alpha  ',
    ]) {
      expect(isDrmKeySystem(ks), ks).toBe(true);
    }
  });

  it('PlayReady / FairPlay 各变体识别', () => {
    for (const ks of [
      'com.microsoft.playready',
      'com.microsoft.playready.recommendation',
      'com.microsoft.playready.hardware',
      'com.chromecast.playready',
      'com.apple.fps',
      'com.apple.fps.1_0',
      'com.apple.fps.3_0',
      'com.apple.streamingkeydelivery',
    ]) {
      expect(isDrmKeySystem(ks), ks).toBe(true);
    }
  });

  it('ClearKey 各变体一律不触发', () => {
    for (const ks of [
      'org.w3.clearkey',
      'org.dashif.clearkey',
      'webkit-org.w3.clearkey',
      'ORG.W3.CLEARKEY',
    ]) {
      expect(isDrmKeySystem(ks), ks).toBe(false);
    }
  });

  it('其余已知与未知 DRM 体系一律视为 DRM', () => {
    expect(isDrmKeySystem('org.marlin')).toBe(true);
    expect(isDrmKeySystem('com.huawei.wiseplay')).toBe(true);
    expect(isDrmKeySystem('com.example.futuredrm')).toBe(true);
  });

  it('空值与垃圾输入防御', () => {
    expect(isDrmKeySystem('')).toBe(false);
    expect(isDrmKeySystem('   ')).toBe(false);
    expect(isDrmKeySystem(null)).toBe(false);
    expect(isDrmKeySystem(undefined)).toBe(false);
    expect(isDrmKeySystem(123)).toBe(false);
    expect(isDrmKeySystem({})).toBe(false);
  });
});

describe('drmVendorLabel', () => {
  it('已知家族给出厂商名', () => {
    expect(drmVendorLabel('com.widevine.alpha')).toBe('Widevine');
    expect(drmVendorLabel('com.microsoft.playready.recommendation')).toBe('PlayReady');
    expect(drmVendorLabel('com.apple.fps.2_0')).toBe('FairPlay');
    expect(drmVendorLabel('org.marlin')).toBe('Marlin');
  });

  it('点边界：相似串不得误标厂商', () => {
    // 仍是 DRM（EME 存在即 DRM），但不能挂着 Widevine 的名字
    expect(isDrmKeySystem('com.widevinescam')).toBe(true);
    expect(drmVendorLabel('com.widevinescam')).toBe(null);
    expect(drmVendorLabel('com.microsoft.playreadyx')).toBe(null);
  });

  it('ClearKey / 空值 / 未知体系无标签', () => {
    expect(drmVendorLabel('org.w3.clearkey')).toBe(null);
    expect(drmVendorLabel('')).toBe(null);
    expect(drmVendorLabel(null)).toBe(null);
    expect(drmVendorLabel('com.example.futuredrm')).toBe(null);
  });
});

describe('drmCardText', () => {
  it('Widevine 文案含厂商名与原始 keySystem', () => {
    const { title, body } = drmCardText('com.widevine.alpha');
    expect(title.length).toBeGreaterThan(0);
    expect(body).toContain('Widevine');
    expect(body).toContain('com.widevine.alpha');
    expect(body).toContain('系统浏览器');
  });

  it('未知体系退化为通用文案且不抛错', () => {
    const { title, body } = drmCardText('com.example.futuredrm');
    expect(title.length).toBeGreaterThan(0);
    expect(body).toContain('com.example.futuredrm');
    expect(body).not.toContain('undefined');
  });

  it('垃圾输入也不许抛错', () => {
    for (const junk of ['', null, undefined, 123, {}]) {
      const card = drmCardText(junk);
      expect(typeof card.title).toBe('string');
      expect(typeof card.body).toBe('string');
    }
  });
});
