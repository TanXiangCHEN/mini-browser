/* =========================================================
   MINI · 滚动叙事引擎（纯原生，无依赖）
   1. 平滑滚动跟随值 + 进度条
   2. 多层视差
   3. 交错入场 / 流光 / 字符显现 / 乱码解码 / 文字变形
   4. 固定式滚动叙事
   5. 滚动缩放
   6. 120 帧程序化拆解序列
   7. 横向滚动 + scroll-snap
   8. 无限跑马灯
   9. 速度感知形变 + 方向感知 + 惯性尾巴
  10. 真·Z轴纵深穿越 / 逐字点亮 / 主题呼吸
   ========================================================= */
(() => {
  'use strict';
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- 1. 平滑滚动跟随值 + 惯性尾巴 ---------- */
  // targetY 是原生滚动位置；smoothY 用速度+阻尼追随，起停有惯性尾巴而非急停
  const state = {
    targetY: window.scrollY,
    smoothY: window.scrollY,
    vel: 0, // 平滑后的滚动速度（px/帧）
    lastSmooth: window.scrollY,
  };
  addEventListener(
    'scroll',
    () => {
      state.targetY = window.scrollY;
    },
    { passive: true },
  );

  /* ---------- 逐字点亮：把标题拆成 .kw，滚动进度逐字高亮 ---------- */
  const karaokes = $$('[data-karaoke]').map((el) => {
    const text = el.textContent.trim();
    el.textContent = '';
    const words = [...text].map((ch) => {
      const span = document.createElement('span');
      span.className = 'kw';
      span.textContent = ch === ' ' ? '\u00a0' : ch;
      el.appendChild(span);
      return span;
    });
    return { el, words, track: el.closest('[data-karaoke-track]') || el };
  });
  function updateKaraoke() {
    karaokes.forEach(({ el, words, track }) => {
      const r = track.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight) return;
      // 用所在区块的滚动进度驱动：区块滚过视口的比例
      const total = Math.max(track.offsetHeight - innerHeight, 1);
      const p = clamp(-r.top / total);
      const lit = Math.round(p * words.length);
      words.forEach((w, i) => w.classList.toggle('lit', i < lit));
    });
  }

  /* ---------- 2. logo 逐字符显现 ---------- */
  $$('[data-char-in]').forEach((el) => {
    const text = el.textContent.trim();
    el.textContent = '';
    [...text].forEach((ch, i) => {
      const span = document.createElement('span');
      span.className = 'ch';
      span.style.setProperty('--i', i);
      span.textContent = ch;
      el.appendChild(span);
    });
  });

  /* ---------- 3. 交错入场 + 文字变形 + 乱码解码 ---------- */
  const revealObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const el = entry.target;
        const stagger = Number(el.dataset.stagger || 0);
        // 卖点文字：变形动画（替代普通 reveal）
        if (el.hasAttribute('data-morph')) {
          // 先清掉 reveal 的位移，再触发变形动画
          el.classList.add('is-visible');
          setTimeout(() => el.classList.add('is-morphed'), stagger * 110);
        } else {
          el.style.transitionDelay = `${stagger * 110}ms`;
          el.classList.add('is-visible');
        }
        // 参数数字乱码解码
        if (el.hasAttribute('data-decode')) {
          const finalStr = el.dataset.decode;
          setTimeout(() => scramble(el, finalStr, 1000 + stagger * 60), stagger * 110);
        }
        revealObserver.unobserve(el);
      });
    },
    { threshold: 0.25 },
  );
  $$('[data-reveal]').forEach((el) => revealObserver.observe(el));

  // 独立的解码观察（参数卡本身也是 reveal，但解码单独触发更稳）
  const decodeObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const el = entry.target;
        if (el.dataset.decoded) return;
        el.dataset.decoded = '1';
        scramble(el, el.dataset.decode, 1100);
        decodeObserver.unobserve(el);
      });
    },
    { threshold: 0.6 },
  );
  $$('[data-decode]').forEach((el) => decodeObserver.observe(el));

  function scramble(el, finalStr, duration) {
    if (reduceMotion) {
      el.textContent = finalStr;
      return;
    }
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!<>-_=+*#?';
    const t0 = performance.now();
    (function tick(now) {
      const t = clamp((now - t0) / duration);
      const e = 1 - Math.pow(1 - t, 3);
      let out = '';
      for (let i = 0; i < finalStr.length; i++) {
        const ch = finalStr[i];
        const revealAt = (i / finalStr.length) * 0.55;
        out += e > revealAt || ch === ' ' ? ch : chars[(Math.random() * chars.length) | 0];
      }
      el.textContent = out;
      if (t < 1) requestAnimationFrame(tick);
      else el.textContent = finalStr;
    })(t0);
  }

  /* ---------- 8. 跑马灯：复制内容实现无缝 ---------- */
  $$('[data-marquee]').forEach((m) => {
    const track = $('.marquee__track', m);
    const group = $('.marquee__group', track);
    if (group) track.appendChild(group.cloneNode(true));
  });

  /* ---------- 7. 版本横向滚动 + wheel→横向 ---------- */
  const rail = $('#versionsRail');
  if (rail) {
    rail.addEventListener(
      'wheel',
      (e) => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          const before = rail.scrollLeft;
          rail.scrollLeft += e.deltaY * 1.15;
          if (rail.scrollLeft !== before) e.preventDefault();
        }
      },
      { passive: false },
    );
    // 点卡片内按钮不触发滚动误操作
    $$('.vcard .spring-btn', rail).forEach((btn) =>
      btn.addEventListener('click', () => {
        btn.animate([{ transform: 'scale(.94)' }, { transform: 'scale(1)' }], {
          duration: 380,
          easing: 'cubic-bezier(.34,1.56,.64,1)',
        });
      }),
    );
  }

  /* ---------- 按钮平滑定位 ---------- */
  $$('[data-scroll-to]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const t = $(btn.dataset.scrollTo);
      if (t) t.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    }),
  );

  /* ---------- 4. 固定式滚动叙事 ---------- */
  const craft = $('#craft');
  const steps = $$('.craft-step');
  const craftBrowser = $('#craftBrowser');
  const craftIndex = $('#craftIndex');
  let activeStep = -1;
  function updateCraft() {
    if (!craft) return;
    const rect = craft.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight) return;
    const focusY = innerHeight * 0.45;
    let best = 0,
      bestDist = Infinity;
    steps.forEach((s, i) => {
      const r = s.getBoundingClientRect();
      const center = r.top + r.height / 2;
      const d = Math.abs(center - focusY);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    if (best !== activeStep) {
      activeStep = best;
      steps.forEach((s, i) => s.classList.toggle('is-active', i === best));
      const layer = steps[best].dataset.layer;
      if (craftBrowser) craftBrowser.dataset.active = layer;
      if (craftIndex) craftIndex.textContent = String(best + 1).padStart(2, '0');
    }
  }

  /* ---------- 5. 滚动缩放 ---------- */
  const zoom = $('#zoom');
  const zoomTarget = $('#zoomTarget');
  const zoomLabel = $('#zoomLabel');
  function updateZoom() {
    if (!zoom || !zoomTarget) return;
    const rect = zoom.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight) return;
    const total = zoom.offsetHeight - innerHeight;
    const p = clamp(-rect.top / Math.max(total, 1));
    const scale = 0.62 + Math.pow(p, 1.25) * 2.55;
    zoomTarget.style.transform = `scale(${scale})`;
    if (zoomLabel)
      zoomLabel.textContent = p > 0.82 ? 'RENDER · 60 FPS' : p > 0.5 ? 'V8 · PARSE' : 'MINI ENGINE';
  }

  /* ---------- 真·Z轴纵深穿越：把镜头 translateZ 推过多层面板 ---------- */
  const depth = $('#depth');
  const depthStack = $('#depthStack');
  function updateDepth() {
    if (!depth || !depthStack) return;
    const rect = depth.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight) return;
    const total = depth.offsetHeight - innerHeight;
    const p = clamp(-rect.top / Math.max(total, 1));
    // 从 +520 推到 -520：依次穿过 i=0..4 的层（每层相隔 130px）
    const z = 520 - p * 1040;
    const rx = p * 6 - 3;
    depthStack.style.transform = `translateZ(${z}px) rotateX(${rx}deg)`;
  }

  /* ---------- 6. 120 帧程序化拆解序列（实时绘制 + 量化帧） ---------- */
  const seqSection = $('#sequence');
  const canvas = $('#seqCanvas');
  const seqFrame = $('#seqFrame');
  const seqTrack = $('#seqTrack');
  const ctx = canvas ? canvas.getContext('2d') : null;
  const CW = 1200,
    CH = 800;
  const LAYERS = [
    { name: '界面 UI', c1: '#4da3ff', c2: '#2b6fd0', w: 620, d: 380 },
    { name: '网络层', c1: '#5ec8ff', c2: '#2b8fd0', w: 560, d: 340 },
    { name: '渲染引擎', c1: '#8f7bff', c2: '#5a45c8', w: 500, d: 300 },
    { name: '隐私防护', c1: '#2ee6b6', c2: '#159b78', w: 440, d: 260 },
    { name: '本地存储', c1: '#ffb84d', c2: '#c97a12', w: 380, d: 220 },
    { name: 'MINI 内核', c1: '#ff6b8a', c2: '#c22e55', w: 320, d: 180 },
  ];
  const cos30 = Math.cos(Math.PI / 6),
    sin30 = Math.sin(Math.PI / 6);
  function iso(x, y, z, cx, cy) {
    return [cx + (x - y) * cos30, cy + (x + y) * sin30 - z];
  }
  function drawFrame(p) {
    if (!ctx) return;
    ctx.clearRect(0, 0, CW, CH);
    const cx = CW * 0.5,
      cy = CH * 0.46;
    const gap = 10 + p * 78; // 层间距随进度拉开
    const n = LAYERS.length;
    const lift = (n - 1) / 2;
    // 先画连接虚线（从下到上贯穿中心）
    ctx.save();
    ctx.strokeStyle = 'rgba(157,196,255,.22)';
    ctx.setLineDash([6, 8]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    const top = iso(0, 0, lift * gap + 60, cx, cy);
    const bot = iso(0, 0, -lift * gap - 10, cx, cy);
    ctx.moveTo(bot[0], bot[1]);
    ctx.lineTo(top[0], top[1]);
    ctx.stroke();
    ctx.restore();

    LAYERS.forEach((L, i) => {
      const z = (i - lift) * gap;
      const hw = L.w / 2,
        hd = L.d / 2,
        th = 14;
      const A = iso(-hw, -hd, z, cx, cy);
      const B = iso(hw, -hd, z, cx, cy);
      const C = iso(hw, hd, z, cx, cy);
      const D = iso(-hw, hd, z, cx, cy);
      const A2 = [A[0], A[1] + th],
        B2 = [B[0], B[1] + th],
        C2 = [C[0], C[1] + th],
        D2 = [D[0], D[1] + th];
      const poly = (pts) => {
        ctx.beginPath();
        pts.forEach((pt, k) => (k ? ctx.lineTo(pt[0], pt[1]) : ctx.moveTo(pt[0], pt[1])));
        ctx.closePath();
      };

      // 厚度侧面
      const gSide = ctx.createLinearGradient(0, A[1], 0, A2[1] + 30);
      gSide.addColorStop(0, L.c2);
      gSide.addColorStop(1, '#0a0e16');
      ctx.fillStyle = gSide;
      poly([B, C, C2, B2]);
      ctx.fill();
      ctx.fillStyle = gSide;
      poly([C, D, D2, C2]);
      ctx.fill();

      // 顶面
      const gTop = ctx.createLinearGradient(A[0], A[1], C[0], C[1]);
      gTop.addColorStop(0, L.c1);
      gTop.addColorStop(1, L.c2);
      ctx.fillStyle = gTop;
      poly([A, B, C, D]);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.35)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // 标签
      const c = iso(0, 0, z, cx, cy);
      ctx.fillStyle = 'rgba(255,255,255,.92)';
      ctx.font = '700 20px -apple-system,"PingFang SC",sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(L.name, c[0], c[1] - 4);

      // 界面层加细节：窗口条 + 三个点
      if (i === 0) {
        ctx.fillStyle = 'rgba(0,0,0,.28)';
        ctx.fillRect(c[0] - 150, c[1] + 14, 300, 30);
        ['#ff5f57', '#febc2e', '#28c840'].forEach((col, k) => {
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.arc(c[0] - 132 + k * 20, c[1] + 29, 5, 0, 7);
          ctx.fill();
        });
      }
    });
  }
  function updateSequence() {
    if (!seqSection || !ctx) return;
    const rect = seqSection.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight) return;
    const total = seqSection.offsetHeight - innerHeight;
    const p = clamp(-rect.top / Math.max(total, 1));
    const frame = Math.min(119, Math.floor(p * 120));
    drawFrame(frame / 119);
    if (seqFrame) seqFrame.textContent = String(frame + 1).padStart(3, '0');
    if (seqTrack) seqTrack.style.width = `${p * 100}%`;
  }

  /* ---------- 视差元素 ---------- */
  const parallaxEls = $$('[data-parallax]').map((el) => ({
    el,
    s: parseFloat(el.dataset.parallax),
  }));

  /* ---------- 主循环 ---------- */
  const progressBar = $('#scrollProgress');
  const rootStyle = document.documentElement.style;
  function loop() {
    const prev = state.smoothY;
    // 惯性追随：lerp + 阻尼，起停有尾巴而非急停（reduceMotion 时直接跟随）
    state.smoothY += (state.targetY - state.smoothY) * (reduceMotion ? 1 : 0.11);
    const sy = state.smoothY;

    // 滚动速度（px/帧）与方向：用于速度形变与方向感知
    const rawVel = sy - prev;
    state.vel += (rawVel - state.vel) * 0.25; // 平滑速度
    const dir = state.vel >= 0 ? 1 : -1; // 方向
    const speedN = clamp(Math.abs(state.vel) / 42); // 归一化 0..1
    const signedVel = clamp(state.vel / 42, -1, 1);
    rootStyle.setProperty('--vel', signedVel.toFixed(3));
    rootStyle.setProperty('--dir', dir);

    // 进度条 + 主题呼吸进度
    const max = document.documentElement.scrollHeight - innerHeight;
    const gp = clamp(max > 0 ? sy / max : 0);
    if (progressBar) progressBar.style.width = `${gp * 100}%`;
    // 呼吸：进来淡入、中段最强、尾部回落；色相随进度微移
    const breath = Math.sin(gp * Math.PI) * (0.35 + speedN * 0.65);
    rootStyle.setProperty('--breath', breath.toFixed(3));
    rootStyle.setProperty('--hue', `${(gp * 24).toFixed(1)}deg`);

    // 视差：相对视口中心的位移；方向感知让远近层反向轻微偏移
    parallaxEls.forEach(({ el, s }) => {
      const r = el.getBoundingClientRect();
      const centerOffset = r.top + r.height / 2 - innerHeight / 2;
      const dirNudge = dir * speedN * -8 * s; // 快滚时按方向轻微拉伸层次
      el.style.transform = `translate3d(0, ${centerOffset * s + dirNudge}px, 0)`;
    });

    updateCraft();
    updateZoom();
    updateDepth();
    updateSequence();
    updateKaraoke();
    requestAnimationFrame(loop);
  }

  // 初始绘制 + 启动
  drawFrame(0);
  requestAnimationFrame(loop);
})();
