'use strict';

/**
 * model3d · 渲染层面板（独立脚本，不撑大 app.js 行数棘轮）
 *
 * 只负责界面与交互；几何/导出全在主进程域模块完成。
 * 依赖通过 open({ omni, toast, activeTab, openModal }) 注入，便于 Web 模式与自检。
 */
(function installModel3DPanel() {
  function open({ omni, toast, activeTab, openModal }) {
    const api = omni;
    if (!api || typeof api.model3dExport !== 'function') {
      toast('当前环境不支持 3D 导出（Web 演示）');
      return;
    }
    const st = { dataUrl: '', viewer: null, busy: false, timer: null };
    openModal({
      title: '网页截图 → 3D 模型',
      bodyHTML:
        '<div class="model3d" id="model3dRoot">' +
        '<div class="model3d-note">两种模式：<b>抓取网页真实 3D 模型</b>（页面已加载的 GLB，原样导出）或把截图贴到本地几何体（不是 AI 图生 3D）。</div>' +
        '<div class="model3d-capture" id="model3dCapture">' +
        '<div class="model3d-capture-head"><b>模式 A · 抓取当前网页的真实 3D 模型</b></div>' +
        '<div class="model3d-steps">① 检测页面模型 → ② 选择模型 → ③ 抓取并导出 GLB / OBJ+MTL</div>' +
        '<div class="model3d-row"><button class="btn primary" type="button" data-m3="detect">① 检测当前网页模型</button></div>' +
        '<label class="model3d-field">页面模型 <select name="m3Candidate" id="m3Candidate"><option value="">未检测到模型</option></select></label>' +
        '<label class="model3d-check"><input name="m3ConvertObj" type="checkbox"> 同时导出 OBJ+MTL+贴图（约 20 倍体积）</label>' +
        '<button class="btn primary" type="button" data-m3="capture">② 抓取真实模型到工作空间</button>' +
        '<div class="model3d-status" id="m3CaptureStatus">打开含 3D 模型的网页后点“检测”</div>' +
        '</div>' +
        '<div class="model3d-divider">— 或 — 模式 B：截图贴到本地几何体 —</div>' +
        '<div class="model3d-grid">' +
        '<div class="model3d-stage"><canvas class="model3d-canvas" id="model3dCanvas"></canvas>' +
        '<img class="model3d-fallback" id="model3dFallback" alt="截图预览" hidden></div>' +
        '<div class="model3d-side">' +
        '<button class="btn primary" type="button" data-m3="shot">① 截取当前网页</button>' +
        '<div class="model3d-thumb" id="model3dThumb">尚未截图</div>' +
        '<label class="model3d-field">几何体 <select name="m3Kind">' +
        '<option value="panel">屏幕面板</option>' +
        '<option value="cube">立方体 · 六面贴图</option>' +
        '<option value="card">卡牌 · 圆角倒角</option>' +
        '<option value="book">书页 · 对开</option>' +
        '</select></label>' +
        '<label class="model3d-field">厚度 <input name="m3Thickness" type="range" min="0.02" max="0.6" step="0.01" value="0.12"><span id="m3ThickVal">0.12</span></label>' +
        '<label class="model3d-field">边框 <input name="m3Border" type="range" min="0" max="0.2" step="0.01" value="0.03"><span id="m3BorderVal">0.03</span></label>' +
        '<label class="model3d-field">侧边色 <input name="m3BorderColor" type="color" value="#8891a6"></label>' +
        '<label class="model3d-field">粗糙度 <input name="m3Roughness" type="range" min="0" max="1" step="0.05" value="0.9"><span id="m3RoughVal">0.90</span></label>' +
        '<label class="model3d-check"><input name="m3Double" type="checkbox" checked> 双面显示</label>' +
        '<label class="model3d-check"><input name="m3Transparent" type="checkbox"> 透明背景</label>' +
        '<div class="model3d-row"><button class="btn ghost" type="button" data-m3="reset">重置视角</button></div>' +
        '<label class="model3d-field">格式 <select name="m3Format"><option value="glb">GLB · 贴图内嵌</option><option value="obj">OBJ + MTL · 贴图另存</option></select></label>' +
        '<button class="btn primary" type="button" data-m3="export">③ 导出模型</button>' +
        '<div class="model3d-status" id="model3dStatus">读取工作空间…</div>' +
        '</div></div></div>',
      okText: '关闭',
      onOpen(card) {
        card.classList.add('modal--wide');
        const cancel = card.querySelector('[data-cancel]');
        if (cancel) cancel.hidden = true;
        const q = (sel) => card.querySelector(sel);
        const canvas = q('#model3dCanvas');
        const fallback = q('#model3dFallback');
        const thumb = q('#model3dThumb');
        const status = q('#model3dStatus');
        const kind = q('[name="m3Kind"]');
        const thick = q('[name="m3Thickness"]');
        const border = q('[name="m3Border"]');
        const borderColor = q('[name="m3BorderColor"]');
        const roughness = q('[name="m3Roughness"]');
        const doubleSided = q('[name="m3Double"]');
        const transparent = q('[name="m3Transparent"]');
        const fmt = q('[name="m3Format"]');
        const setStatus = (t) => {
          if (status) status.textContent = t;
        };
        const params = () => ({
          kind: kind?.value || 'panel',
          thickness: Number(thick?.value || 0.12),
          border: Number(border?.value || 0.03),
          material: {
            borderColor: borderColor?.value || '#8892a6',
            roughness: Number(roughness?.value || 0.9),
            doubleSided: doubleSided ? !!doubleSided.checked : true,
            transparent: transparent ? !!transparent.checked : false,
            opacity: 0.6,
          },
        });
        const applyMaterial = (mat) => {
          if (viewer?.supported && mat) viewer.setMaterial?.(mat);
        };

        const factory = window.MB_MODEL3D_VIEWER;
        const viewer = factory && typeof factory.create === 'function' ? factory.create(canvas) : null;
        st.viewer = viewer;
        if (!viewer || !viewer.supported) {
          if (canvas) canvas.hidden = true;
          if (fallback) fallback.hidden = false;
        }
        if (typeof MutationObserver === 'function') {
          const obs = new MutationObserver(() => {
            if (!document.body.contains(card)) {
              obs.disconnect();
              try {
                viewer?.destroy?.();
              } catch (_) {}
            }
          });
          obs.observe(document.body, { childList: true, subtree: true });
        }

        const refreshGeometry = async () => {
          if (!st.dataUrl) return;
          const p = params();
          const r = await api
            .model3dExport({ preview: true, dataUrl: st.dataUrl, params: p })
            .catch(() => null);
          if (r?.ok && r.geometry && viewer?.supported) {
            viewer.setGeometry(r.geometry);
            applyMaterial(r.material || p.material);
            viewer.resize();
          }
        };
        const debouncedRefresh = () => {
          clearTimeout(st.timer);
          st.timer = setTimeout(() => void refreshGeometry(), 180);
        };

        const takeShot = async () => {
          const tab = typeof activeTab === 'function' ? activeTab() : null;
          if (!tab || tab.kind !== 'page') {
            toast('当前没有可截图的网页');
            return;
          }
          const dataUrl = await omni.screenshot(tab.id).catch(() => null);
          if (!dataUrl) {
            toast('截图失败');
            return;
          }
          st.dataUrl = dataUrl;
          if (thumb) {
            thumb.textContent = '';
            const img = new Image();
            img.src = dataUrl;
            img.alt = '当前网页截图';
            img.style.cssText = 'max-width:100%;max-height:96px;display:block;border-radius:6px';
            thumb.appendChild(img);
          }
          if (!viewer?.supported && fallback) fallback.src = dataUrl;
          if (viewer?.supported) {
            viewer.setImage(dataUrl);
            applyMaterial(params().material);
          }
          await refreshGeometry();
          setStatus(
            viewer?.supported
              ? '已截取当前网页 · 拖动旋转 / 滚轮缩放'
              : '已截取当前网页 · 当前环境无 WebGL，显示 2D 贴图（仍可导出）',
          );
        };

        const doExport = async () => {
          if (!st.dataUrl) {
            toast('请先截取当前网页');
            return;
          }
          if (st.busy) return;
          st.busy = true;
          setStatus('正在本地生成模型…');
          try {
            const r = await api.model3dExport({
              dataUrl: st.dataUrl,
              format: fmt?.value || 'glb',
              filename: '网页截图模型',
              params: params(),
            });
            if (!r?.ok) {
              const why = r?.error || '未知错误';
              setStatus('导出失败：' + why);
              toast('导出失败：' + why);
              return;
            }
            setStatus('已导出 ' + r.name + '（' + (r.files?.length || 1) + ' 个文件）到 AI 工作空间');
            toast('3D 模型已导出：' + r.name);
          } finally {
            st.busy = false;
          }
        };

        const capSelect = q('#m3Candidate');
        const capStatus = q('#m3CaptureStatus');
        const setCapStatus = (t) => { if (capStatus) capStatus.textContent = t; };

        const doDetect = async () => {
          if (!capSelect) return;
          setCapStatus('正在读取当前网页加载的模型…');
          try {
            const s = await api.model3dStatus?.();
            const list = Array.isArray(s?.candidates) ? s.candidates : [];
            capSelect.innerHTML = '';
            if (!list.length) {
              const o = document.createElement('option');
              o.value = ''; o.textContent = '未检测到模型（请打开含 3D 的网页）';
              capSelect.appendChild(o);
              setCapStatus('当前页面没有检测到 GLB/glTF 模型');
              return;
            }
            list.forEach((c, i) => {
              const o = document.createElement('option');
              o.value = c.url;
              const mb = c.bytes ? ' · ' + (c.bytes / 1024 / 1024).toFixed(1) + 'MB' : '';
              o.textContent = (c.kind || 'glb').toUpperCase() + ' · ' + (c.host || '页面资源') + mb + (i === 0 ? '（最新）' : '');
              capSelect.appendChild(o);
            });
            setCapStatus('检测到 ' + list.length + ' 个模型，选择后点抓取');
          } catch (e) {
            setCapStatus('检测失败：' + String(e?.message || e));
          }
        };

        const doCapture = async () => {
          const url = capSelect?.value;
          if (!url) { toast('请先检测并选择一个模型'); return; }
          if (st.busy) return;
          const convertObj = !!(q('[name="m3ConvertObj"]')?.checked);
          st.busy = true;
          setCapStatus('正在抓取真实模型并写入工作空间…');
          try {
            const r = await api.model3dExport({
              capture: true,
              url,
              filename: '网页3D模型',
              convertObj,
            });
            if (!r?.ok) {
              const why = r?.error || '未知错误';
              setCapStatus('抓取失败：' + why);
              toast('抓取失败：' + why);
              return;
            }
            const totalMb = (r.files || []).reduce((n, f) => n + (f.bytes || 0), 0) / 1024 / 1024;
            const objInfo = r.obj ? ' · ' + r.obj.vertices.toLocaleString() + ' 顶点 / ' + r.obj.faces.toLocaleString() + ' 面' : '';
            setCapStatus('已导出 ' + (r.files?.length || 1) + ' 个文件（' + totalMb.toFixed(1) + 'MB）到 AI 工作空间' + objInfo + (r.objError ? ' · ' + r.objError : ''));
            toast('真实模型已抓取到工作空间');
          } finally {
            st.busy = false;
          }
        };

        q('[data-m3="shot"]')?.addEventListener('click', () => void takeShot());
        q('[data-m3="export"]')?.addEventListener('click', () => void doExport());
        q('[data-m3="detect"]')?.addEventListener('click', () => void doDetect());
        q('[data-m3="capture"]')?.addEventListener('click', () => void doCapture());
        q('[data-m3="reset"]')?.addEventListener('click', () => viewer?.reset?.());
        if (thick)
          thick.addEventListener('input', () => {
            if (q('#m3ThickVal')) q('#m3ThickVal').textContent = Number(thick.value).toFixed(2);
            debouncedRefresh();
          });
        if (border)
          border.addEventListener('input', () => {
            if (q('#m3BorderVal')) q('#m3BorderVal').textContent = Number(border.value).toFixed(2);
            debouncedRefresh();
          });
        for (const el of [kind, borderColor, roughness, doubleSided, transparent]) {
          if (!el) continue;
          el.addEventListener(el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input', () => {
            if (el === roughness && q('#m3RoughVal')) q('#m3RoughVal').textContent = Number(roughness.value).toFixed(2);
            // 纯材质参数无需重算几何：直接推给预览，避免资源浪费
            if (el !== kind) applyMaterial(params().material);
            debouncedRefresh();
          });
        }

        void (async () => {
          try {
            const s = await api.model3dStatus?.();
            if (!s?.workspaceReady) setStatus('未设置 AI 工作空间，请先在设置里选择文件夹');
            // 打开面板即自动检测一次页面模型，省去手动点“检测”
            const list = Array.isArray(s?.candidates) ? s.candidates : [];
            if (list.length && capSelect) {
              capSelect.innerHTML = '';
              list.forEach((c, i) => {
                const o = document.createElement('option');
                o.value = c.url;
                const mb = c.bytes ? ' · ' + (c.bytes / 1024 / 1024).toFixed(1) + 'MB' : '';
                o.textContent = (c.kind || 'glb').toUpperCase() + ' · ' + (c.host || '页面资源') + mb + (i === 0 ? '（最新）' : '');
                capSelect.appendChild(o);
              });
              setCapStatus('检测到 ' + list.length + ' 个模型，可直接抓取');
            } else if (s?.captureReady === false) {
              setCapStatus('当前版本不支持网页模型抓取');
            }
          } catch (_) {
            /* 状态读取失败不阻断截图 */
          }
        })();
        void takeShot();
      },
    });
  }

  window.MB_MODEL3D_PANEL = Object.freeze({ open });
})();
