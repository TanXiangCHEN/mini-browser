/**
 * 页面缩放控制器（E-04 主进程按域拆分第一刀，2026-12-01）。
 *
 * 从 electron/main.mjs 外移，行为与文案保持不变。主进程的可变状态
 * （tabViews / activeTabId）与 UI 通道通过依赖注入传入——模块内不能
 * 持有它们的快照，否则切换窗口后 tabViews 被替换会读到旧引用。
 *
 * 历史行为：Ctrl +/=、-、0 在 before-input-event 里直接调 by / setZoomLevel。
 */

/** 缩放档位的合法边界：50% ~ 250%，与既有 -3~5 基本一致 */
export const ZOOM_MIN = -3;
export const ZOOM_MAX = 5;

/** zoom level → 百分比。Chromium 每级是 1.2 倍，level 0 = 100%。 */
export function zoomPercent(level) {
  const n = Number(level);
  if (!Number.isFinite(n)) return 100;
  return Math.round(Math.pow(1.2, n) * 100);
}

/** 百分比 → 最近的 zoom level（UI 档位菜单用） */
export function zoomLevelFromPercent(percent) {
  const n = Number(percent);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.log(n / 100) / Math.log(1.2);
}

/**
 * @param {{ getWc: () => any, sendToUI: (channel: string, payload: unknown) => void }} deps
 */
export function createZoomController({ getWc, sendToUI }) {
  /** 当前活动页的 WebContents（起始页 / 无标签时为 null） */
  const currentWc = () => {
    const wc = getWc();
    return wc && !wc.isDestroyed() ? wc : null;
  };

  /** 缩放状态快照：UI 用它渲染百分比按钮，切标签/导航后主动拉一次 */
  const stateForUI = () => {
    const wc = currentWc();
    const level = wc ? wc.getZoomLevel() : 0;
    return { ok: true, level, percent: zoomPercent(level), min: ZOOM_MIN, max: ZOOM_MAX };
  };

  /** 把最新档位推给 UI：快捷键在网页视图里触发，UI 自己收不到 keydown */
  const publish = () => sendToUI("omnibox:zoom-changed", stateForUI());

  /** 每站点缩放（保留原 ±0.1 步进，快捷键/滚轮共用） */
  const by = (wc, delta) => {
    if (!wc || wc.isDestroyed()) return stateForUI();
    const next = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, wc.getZoomLevel() + delta));
    wc.setZoomLevel(next);
    publish();
    return stateForUI();
  };

  /** 按绝对 level / 百分比设置缩放，供 UI 档位菜单调用 */
  const set = (level, percent) => {
    const wc = currentWc();
    if (!wc) return stateForUI();
    const raw =
      level === undefined || level === null ? zoomLevelFromPercent(percent) : Number(level);
    const next = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Number.isFinite(raw) ? raw : 0));
    wc.setZoomLevel(next);
    publish();
    return stateForUI();
  };

  /** 重置为 100%（档位 0） */
  const reset = () => {
    const wc = currentWc();
    if (!wc) return stateForUI();
    wc.setZoomLevel(0);
    publish();
    return stateForUI();
  };

  return { currentWc, stateForUI, publish, by, set, reset };
}
