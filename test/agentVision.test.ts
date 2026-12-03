import { describe, expect, it } from 'vitest';
import {
  GRID_SCRIPT,
  REMOVE_GRID_SCRIPT,
  createVisionSession,
  fingerprintChanged,
  isVisionRef,
  looksBlocked,
  toCdpPoint,
} from '../electron/agent/vision.mjs';
import { createAgentActions } from '../electron/agent/actions.mjs';
import { FAIL_CODES } from '../electron/agent/failure.mjs';

/**
 * P2 · 视觉兜底（纯函数 + 假 wc，不开 Electron）。
 *
 * 验收口径是「see → 读图给坐标 → clickAt → 回读验证」的完整闭环：
 *   - 换算层：统一用 imageScale，不从截图高度反推 Y（真机 scaleX≠scaleY）；
 *   - 会话层：导航/重排后旧 ref 一律 VIEW_CHANGED，不静默点错；
 *   - 对抗层：遮挡点必须报 PICK_OCCLUDED，越界点报 PICK_OUT_OF_VIEWPORT；
 *   - 动作层：see/clickAt 走注入会话，数字 ref 仍走原页面助手。
 */

const GEOM = {
  cssW: 850,
  cssH: 592,
  dpr: 2.5,
  zoom: 1,
  scale: 2.5,
  // 真机基础探针实测：宽严格按 dpr 换算，高按 1423/592=2.4037。
  // 缩略图长边压到 1024 后 imageScale = 1024/850 ≈ 1.2059。
  imageW: 1024,
  imageH: 685,
  origW: 2125,
  origH: 1423,
  imageScale: Number((1024 / 850).toFixed(4)),
};

function fakeVision(opts: { url?: () => string; hit?: unknown; navigated?: boolean } = {}) {
  const calls: Array<{ method: string; params: any }> = [];
  let url = opts.url ? String(opts.url()) : 'https://example.com/one';
  const executeCalls: string[] = [];
  let probeCount = 0;
  const session = createVisionSession({
    send: async (method, params) => {
      calls.push({ method, params: params as any });
      return {};
    },
    attach: async () => {},
    execute: async (code) => {
      executeCalls.push(code);
      if (code === GRID_SCRIPT) return { w: 850, h: 592, dpr: 2.5 };
      if (code === REMOVE_GRID_SCRIPT) return true;
      if (code.includes('elementFromPoint')) return opts.hit ?? { id: 'target', tag: 'BUTTON' };
      if (code.includes('location.href')) {
        probeCount += 1;
        // 每次读取给不同的文本证据：点击后回读要能看到"页面确实变了"
        return {
          url,
          nodes: 42,
          scrollY: 0,
          w: 850,
          h: 592,
          dpr: 2.5,
          textLen: probeCount,
          textTail: 'n' + probeCount,
        };
      }
      return true;
    },
    capture: async () => ({
      dataURL: 'data:image/jpeg;base64,AAAA',
      width: GEOM.imageW,
      height: GEOM.imageH,
      origW: GEOM.origW,
      origH: GEOM.origH,
    }),
    url: () => url,
    zoom: () => 1,
  });
  return {
    session,
    calls,
    executeCalls,
    navigate: (next: string) => {
      url = next;
    },
  };
}

describe('视觉换算与判定（纯函数）', () => {
  it('统一用 imageScale 换算 X/Y，不从截图高度反推 Y', () => {
    const p = toCdpPoint(GEOM.imageW / 2, GEOM.imageH / 2, GEOM);
    // 两个轴都按同一个缩放比走：中心点应回到 CSS 视口中心
    expect(p.x).toBeCloseTo(425, 0);
    expect(p.y).toBeCloseTo(GEOM.imageH / GEOM.imageScale / 2, 1);
    // 若错误地用 imageH/cssH 反推 Y，结果会是 296/2.4037≈123，明显不等于上面
    expect(Math.abs(p.y - 284.4)).toBeLessThan(2);
  });

  it('视口外的点报 PICK_OUT_OF_VIEWPORT，且 hint 是可提交动作', () => {
    try {
      toCdpPoint(-10, 10, GEOM);
      throw new Error('本应抛错');
    } catch (e: any) {
      expect(e.code).toBe('PICK_OUT_OF_VIEWPORT');
      expect(e.hint).toEqual({ action: 'see' });
    }
  });

  it('几何参数缺失时报 VISION_UNAVAILABLE，不乱猜坐标', () => {
    try {
      toCdpPoint(100, 100, {});
      throw new Error('本应抛错');
    } catch (e: any) {
      expect(e.code).toBe('VISION_UNAVAILABLE');
    }
  });

  it('遮挡层与空命中都能被 looksBlocked 检出', () => {
    expect(looksBlocked({ id: 'veil', tag: 'DIV', cls: '', text: '' })).toBe(true);
    expect(looksBlocked({ id: '', tag: 'DIV', cls: 'modal-backdrop', text: '' })).toBe(true);
    expect(looksBlocked(null)).toBe(true);
    expect(looksBlocked({ id: 'target', tag: 'BUTTON', cls: '', text: '点我' })).toBe(false);
  });

  it('fingerprintChanged 能区分导航 / 滚动 / 节点变化与正常重复读取', () => {
    const a = { url: 'https://a', scrollY: 0, nodes: 10 };
    expect(fingerprintChanged(a, { url: 'https://a', scrollY: 0, nodes: 10 })).toBe(false);
    expect(fingerprintChanged(a, { url: 'https://b', scrollY: 0, nodes: 10 })).toBe(true);
    expect(fingerprintChanged(a, { url: 'https://a', scrollY: 120, nodes: 10 })).toBe(true);
    expect(fingerprintChanged(a, { url: 'https://a', scrollY: 0, nodes: 11 })).toBe(true);
  });

  it('网格脚本是只读标注：pointer-events:none 且用完即移除', () => {
    expect(GRID_SCRIPT).toContain('pointer-events:none');
    expect(GRID_SCRIPT).toContain('__mb_vision_grid');
    expect(REMOVE_GRID_SCRIPT).toContain('.remove()');
  });
});

describe('视觉会话闭环', () => {
  it('see → clickAt 发出三段鼠标事件，回读命中变化才算 verified', async () => {
    const f = fakeVision();
    const shot = await f.session.see();
    expect(shot.ok).toBe(true);
    expect(isVisionRef(shot.ref)).toBe(true);
    expect(shot.image).toContain('data:image/jpeg');
    expect(shot.geometry!.imageScale).toBeCloseTo(GEOM.imageScale, 3);

    const r = await f.session.clickAt({
      ref: shot.ref,
      x: GEOM.imageW / 2,
      y: GEOM.imageH / 2,
    });
    expect(r.ok).toBe(true);
    expect(r.point!.x).toBeGreaterThan(0);
    expect(f.calls.map((c) => c.method)).toEqual([
      'Input.dispatchMouseEvent',
      'Input.dispatchMouseEvent',
      'Input.dispatchMouseEvent',
    ]);
    expect(f.calls.map((c) => c.params.type)).toEqual([
      'mouseMoved',
      'mousePressed',
      'mouseReleased',
    ]);
    expect(f.executeCalls.some((c) => c.includes('__mb_vision_grid'))).toBe(true);
    expect(f.executeCalls.some((c) => c.includes('REMOVE') || c.includes('.remove()'))).toBe(true);
  });

  it('遮挡点报 PICK_OCCLUDED，绝不静默当成点击成功', async () => {
    const f = fakeVision({ hit: { id: 'veil', tag: 'DIV', cls: '', text: '' } });
    const shot = await f.session.see();
    try {
      await f.session.clickAt({ ref: shot.ref, x: 100, y: 100 });
      throw new Error('本应抛错');
    } catch (e: any) {
      expect(e.code).toBe('PICK_OCCLUDED');
      expect(e.retryable).toBe(true);
      expect(e.hint.action).toBe('see');
      expect(f.calls.length).toBe(0); // 点击前就拦住，CDP 一个事件都不能发
    }
  });

  it('导航后旧 ref 一律 VIEW_CHANGED，重新 see() 可恢复', async () => {
    const f = fakeVision();
    const first = await f.session.see();
    f.navigate('https://example.com/two');
    try {
      await f.session.clickAt({ ref: first.ref, x: 100, y: 100 });
      throw new Error('本应抛错');
    } catch (e: any) {
      expect(e.code).toBe('VIEW_CHANGED');
      expect(e.hint).toEqual({ action: 'see' });
    }
    const second = await f.session.see();
    expect(second.ref).not.toBe(first.ref);
    const ok = await f.session.clickAt({ ref: second.ref, x: 100, y: 100 });
    expect(ok.ok).toBe(true);
  });

  it('ref 不匹配也报 VIEW_CHANGED，防止拿旧图坐标点新页面', async () => {
    const f = fakeVision();
    await f.session.see();
    try {
      await f.session.clickAt({ ref: 'v999', x: 100, y: 100 });
      throw new Error('本应抛错');
    } catch (e: any) {
      expect(e.code).toBe('VIEW_CHANGED');
    }
  });
});

describe('失败分类与动作层接线', () => {
  it('P2 两个新失败码不可重试，hint 都是可提交动作', () => {
    expect(FAIL_CODES.VISION_UNAVAILABLE.retry).toBe(false);
    expect(FAIL_CODES.PICK_OUT_OF_VIEWPORT.retry).toBe(false);
    expect(FAIL_CODES.VISION_UNAVAILABLE.hint.action).toBe('observe');
    expect(FAIL_CODES.PICK_OUT_OF_VIEWPORT.hint.action).toBe('see');
  });

  it('动作层：see/clickAt 走注入会话；数字 ref 点击仍走页面助手', async () => {
    const seen: string[] = [];
    const wcCalls: string[] = [];
    const wc = {
      isDestroyed: () => false,
      getURL: () => 'https://example.com',
      getTitle: () => '测试页',
      executeJavaScript: async (code: string) => {
        wcCalls.push(code);
        if (code.includes('__mbAgent.click'))
          return { ok: true, tag: 'BUTTON', count: 1, name: '按钮' };
        if (code.includes('pageHelpers') || code.includes('__mbAgent')) return true;
        if (code.includes('fingerprint') || code.includes('location.href'))
          return { url: 'https://example.com', nodes: 1, scrollY: 0, w: 850, h: 592, dpr: 2.5 };
        return { ok: true, count: 1, name: '按钮' };
      },
    };
    const actions = createAgentActions({
      activeWc: () => wc,
      visionSession: () => ({
        see: async () => {
          seen.push('see');
          return { ok: true, ref: 'v1', image: 'data:x', geometry: GEOM, w: 1024, h: 685 };
        },
        clickAt: async (p: any) => {
          seen.push('clickAt:' + p.ref);
          return { ok: true, verified: true, point: { x: 10, y: 20 } };
        },
        invalidate: () => {},
        isFresh: () => true,
      }),
      stepDelay: 0,
    });
    const shot = await actions.run('see', {});
    expect(shot.ref).toBe('v1');
    const clicked = await actions.run('clickAt', { ref: 'v1', x: 100, y: 100 });
    expect(clicked.verified).toBe(true);
    expect(seen).toEqual(['see', 'clickAt:v1']);
    // 数字 ref 不被视觉会话截走
    const normal = await actions.run('click', { ref: 1 });
    expect(normal.ok).toBe(true);
    expect(seen).toEqual(['see', 'clickAt:v1']);
  });
});
