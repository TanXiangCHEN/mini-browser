/**
 * 资源拷贝端到端自检（npm run grabber:e2e）。
 *
 * 这是全项目最大的一块自检（700+ 行），验证：
 *   视频 / 播放器容器可拖注入、按浏览器规则解析 drag source、
 *   原图 / 视频 / HLS / DASH 分组下载与字节比对、
 *   媒体观察的轮转与容量、代理分流下的回环直连、onCompleted 自动镜像。
 *
 * 原在 main.mjs 内（719 行），2026-11-25 迁出。
 *
 * 依赖注入说明：本函数直接操作主进程的可变状态（streamGroups / streamTasks /
 * mediaSightings 等）。这些都是 Map / Array，**传入的是同一个引用**，
 * 因此在模块内读写与原来等价。唯一的原始值 grabSeq 用 nextGrabSeq() 回调维护，
 * 因为它需要 `++` 回写。
 */
import { mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";

export async function grabberE2E(wc, deps) {
  const {
    session,
    ROOT,
    applyProxy,
    assembleStream,
    broadcastToViews,
    downloadSegments,
    getGrabberConfig,
    getPlaybackCache,
    mirrorMediaSegment,
    readProxySetting,
    saveGrabberConfig,
    sendToUI,
    startStreamGrab,
    streamCandidatesFor,
    mediaSightings,
    streamGroups,
    streamTasks,
    nextGrabSeq,
  } = deps;
  const log = (m) => console.log(`[grabber-e2e] ${m}`);
  const outDir = process.env.OMNIBOX_GRABBER_E2E_DIR || join(ROOT, ".tmp", "grabber-e2e");
  const expectPng = process.env.OMNIBOX_GRABBER_E2E_PNG || "ORIGINAL-PNG";
  const expectVideo = process.env.OMNIBOX_GRABBER_E2E_VIDEO || "ORIGINAL-VIDEO";
  const expectVideo2 = process.env.OMNIBOX_GRABBER_E2E_VIDEO_2 || "ORIGINAL-VIDEO-2";
  const expectHls = process.env.OMNIBOX_GRABBER_E2E_HLS || "HLS-SEG-1\nHLS-SEG-2\nHLS-SEG-3\n";
  const expectGroup =
    process.env.OMNIBOX_GRABBER_E2E_GROUP || "DASH-SEG-0\nDASH-SEG-1\nDASH-SEG-2\n";
  mkdirSync(outDir, { recursive: true });
  const prev = { ...getGrabberConfig() };
  const ses = session.fromPartition("persist:main");
  try {
    // 本地回环不经过用户可能配置的全局代理
    await ses.setProxy({ mode: "direct" });
    saveGrabberConfig({ dir: outDir, enabled: true });
    // P0-4 的「信誉拦截页实测」会把 selftest-tab 导航成 data: 离线拦截页，
    // 而本 e2e 复用同一个视图：不先导航回 fixture，冒烟就会看到 0 个 video。
    // 开关在 loadURL 之前写好，preload 的 document_start sendSync 直接读到 enabled。
    const selftestUrl = String(process.env.OMNIBOX_SELFTEST_URL || "");
    if (selftestUrl && wc.getURL() !== selftestUrl) {
      await wc.loadURL(selftestUrl).catch(() => {});
      await new Promise((r) => setTimeout(r, 300));
    }
    broadcastToViews("grabber:state-changed", { enabled: true });
    sendToUI("omnibox:grabber-state", { enabled: true });
    await new Promise((r) => setTimeout(r, 400));

    // 冒烟：所有 video / 播放器容器已被注入可拖，且记录了原始值
    const smoke = JSON.parse(
      await wc.executeJavaScript(`(() => {
      const vids = Array.from(document.querySelectorAll('video'));
      const player = document.getElementById('player');
      return JSON.stringify({
        total: vids.length,
        draggable: vids.filter(v => v.draggable === true).length,
        marked: vids.filter(v => v.hasAttribute('data-omnibox-video-drag')).length,
        userDrag: vids[0] ? getComputedStyle(vids[0]).webkitUserDrag : '',
        containerDraggable: player ? player.draggable : null,
        containerMarked: player ? player.hasAttribute('data-omnibox-video-drag') : false,
        on: document.documentElement.getAttribute('data-omnibox-grabber-on'),
      });
    })()`),
    );
    log(
      `可拖性冒烟：video ${smoke.draggable}/${smoke.total} 可拖 · 标记 ${smoke.marked} · 容器=${smoke.containerDraggable} · -webkit-user-drag=${smoke.userDrag}`,
    );
    if (
      smoke.total < 3 ||
      smoke.draggable !== smoke.total ||
      smoke.marked !== smoke.total ||
      smoke.containerDraggable !== true ||
      !smoke.containerMarked ||
      smoke.on !== "1"
    ) {
      throw new Error("video / 播放器容器未被正确注入可拖性：" + JSON.stringify(smoke));
    }

    /** 按浏览器规则判定 drag source：命中点 → img 天然可拖 / 祖先链 draggable=true */
    async function resolveDragSource(id, expected) {
      const res = JSON.parse(
        await wc.executeJavaScript(`(() => {
        const el = document.getElementById(${JSON.stringify(id)});
        if (!el) return JSON.stringify({ ok:false });
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2);
        let n = hit && hit.nodeType === 1 ? hit : null;
        let source = null;
        for (let i = 0; i < 6 && n; i++, n = n.parentElement) {
          const native = n.tagName === 'IMG' || (n.tagName === 'A' && n.hasAttribute('href'));
          if (native || n.getAttribute('draggable') === 'true') {
            source = { tag: n.tagName, id: n.id || '' };
            break;
          }
        }
        return JSON.stringify({ ok:true, hit: hit ? hit.tagName + '#' + (hit.id || '') : 'null', source });
      })()`),
      );
      log(
        `命中判定 ${id}：hit=${res.hit} · drag source=${res.source ? res.source.tag + "#" + res.source.id : "null"}（期望 ${expected}）`,
      );
      if (!res.ok || !res.source || res.source.id !== expected) {
        throw new Error(
          `${id}：按浏览器规则找不到可拖源，期望 ${expected}，实际 ${JSON.stringify(res)}`,
        );
      }
      return res.source.id;
    }

    /** 向上一步判定的 drag source 派发 DragEvent，验证解析 → 下载 → 落盘链路 */
    async function fireDrop(sourceId) {
      return JSON.parse(
        await wc.executeJavaScript(`(() => {
        const el = document.getElementById(${JSON.stringify(sourceId)});
        const host = document.getElementById('omnibox-grabber-dock');
        const card = host && host.shadowRoot ? host.shadowRoot.querySelector('[data-card]') : null;
        if (!el || !card) return JSON.stringify({ ok:false });
        const dt = new DataTransfer();
        el.dispatchEvent(new DragEvent('dragstart', { bubbles:true, cancelable:true, dataTransfer:dt }));
        card.dispatchEvent(new DragEvent('dragover', { bubbles:true, cancelable:true, dataTransfer:dt }));
        card.dispatchEvent(new DragEvent('drop', { bubbles:true, cancelable:true, dataTransfer:dt }));
        return JSON.stringify({ ok:true });
      })()`),
      );
    }

    async function dockStatus() {
      return await wc.executeJavaScript(`(() => {
        const host = document.getElementById('omnibox-grabber-dock');
        const st = host && host.shadowRoot ? host.shadowRoot.querySelector('[data-status]') : null;
        return st ? st.textContent : '(no dock)';
      })()`);
    }

    /** 等待目录里出现内容完全匹配的新文件；超时把目录内容一起 dump 出来便于定位 */
    async function waitForContent(before, expected, timeoutMs = 15000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        for (const name of readdirSync(outDir)) {
          if (before.has(name)) continue;
          const p = join(outDir, name);
          try {
            if (readFileSync(p).toString("utf8") === expected) return p;
          } catch {
            /* 写入中 */
          }
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      const dump = readdirSync(outDir)
        .map((f) => {
          try {
            return `${f}=${readFileSync(join(outDir, f)).toString("utf8").slice(0, 40)}`;
          } catch {
            return f;
          }
        })
        .join(", ");
      throw new Error(`未落盘期望内容 ${JSON.stringify(expected)}；目录=[${dump}]`);
    }

    /**
     * 等一个落盘文件出现，且**字节**与期望完全一致。
     * 用于二进制内容（如伪装成 .jpg 的 TS 分片拼接结果）——UTF-8 字符串比对会失真。
     */
    async function waitForBytes(before, expectedBuf, timeoutMs = 15000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        for (const name of readdirSync(outDir)) {
          if (before.has(name)) continue;
          const p = join(outDir, name);
          try {
            const buf = readFileSync(p);
            if (buf.length === expectedBuf.length && buf.equals(expectedBuf)) return p;
          } catch {
            /* 写入中 */
          }
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      const dump = readdirSync(outDir).join(", ");
      throw new Error(`未落盘期望字节内容（${expectedBuf.length} B）；目录=[${dump}]`);
    }

    async function dragAndVerify(id, expectedSource, expected, label) {
      const before = new Set(readdirSync(outDir));
      const sourceId = await resolveDragSource(id, expectedSource);
      const fired = await fireDrop(sourceId);
      if (!fired.ok) throw new Error(`${label}：DragEvent 派发失败`);
      await new Promise((r) => setTimeout(r, 700));
      const diag = await wc.executeJavaScript(`(() => {
        const host = document.getElementById('omnibox-grabber-dock');
        const st = host && host.shadowRoot ? host.shadowRoot.querySelector('[data-status]') : null;
        return st ? st.textContent : '(no dock)';
      })()`);
      log(`${label} 投放区状态：${diag}`);
      const uiDiag = await deps.win.webContents.executeJavaScript(
        `JSON.stringify(state.grabberItems.slice(0, 2))`,
      );
      log(`${label} UI 记录：${uiDiag}`);
      const deadline = Date.now() + 12000;
      let hitPath = "";
      while (Date.now() < deadline && !hitPath) {
        for (const name of readdirSync(outDir)) {
          if (before.has(name)) continue;
          const p = join(outDir, name);
          try {
            if (readFileSync(p).toString("utf8") === expected) {
              hitPath = p;
              break;
            }
          } catch {
            /* 文件可能还在写入 */
          }
        }
        if (!hitPath) await new Promise((r) => setTimeout(r, 150));
      }
      if (!hitPath) {
        const dump = readdirSync(outDir)
          .map((f) => {
            try {
              return `${f}=${readFileSync(join(outDir, f)).toString("utf8").slice(0, 40)}`;
            } catch {
              return f;
            }
          })
          .join(", ");
        throw new Error(
          `${label}：12 秒内未保存出内容为 ${expected} 的原文件；目录=[${dump}]；投放区状态=${diag}`,
        );
      }
      log(`${label}：${basename(hitPath)} · ${statSync(hitPath).size} B · 内容一致`);
    }

    await dragAndVerify("pic", "pic", expectPng, "原图（data-original 优先于 srcset / 缩略图）");
    await dragAndVerify("vid", "vid", expectVideo, "原视频（video controls 可拖 + 直链）");
    await dragAndVerify("cover", "player", expectVideo2, "原视频（播放器覆盖层命中反查）");

    // 兜底路径：dragstart.target 是不含 video 的覆盖层 div，应按坐标反查最近的 video
    const beforeFallback = new Set(readdirSync(outDir));
    await fireDrop("cover");
    await new Promise((r) => setTimeout(r, 700));
    const fbDeadline = Date.now() + 12000;
    let fbHit = "";
    while (Date.now() < fbDeadline && !fbHit) {
      for (const name of readdirSync(outDir)) {
        if (beforeFallback.has(name)) continue;
        try {
          if (readFileSync(join(outDir, name)).toString("utf8") === expectVideo2) {
            fbHit = name;
            break;
          }
        } catch {
          /* 文件可能还在写入 */
        }
      }
      if (!fbHit) await new Promise((r) => setTimeout(r, 150));
    }
    if (!fbHit) throw new Error("覆盖层直投未触发坐标反查（findMediaNear 失效）");
    log(`坐标反查兜底：${fbHit} · 内容一致`);

    // blob / MSE：不落盘，且给出流媒体边界提示或已嗅探到的视频地址供点选
    const beforeBlob = new Set(readdirSync(outDir));
    const blobSrc = await resolveDragSource("vidBlob", "vidBlob");
    await fireDrop(blobSrc);
    await new Promise((r) => setTimeout(r, 700));
    const blobStatus = await dockStatus();
    const extra = readdirSync(outDir).filter((f) => !beforeBlob.has(f));
    if (extra.length) throw new Error(`blob 视频不应落盘，却产生：${extra.join(", ")}`);
    if (!/未检测到|分片|动态加载|检测到 \d+ 个(?:视频地址|来源)/.test(blobStatus)) {
      throw new Error(`blob 视频未给出流媒体边界提示：${blobStatus}`);
    }
    log(`blob 视频：不落盘 · 状态「${blobStatus}」`);

    // 候选列表可读性：必须有唯一推荐项、页面上下文、两行标签，且文字不被裁切
    const candDiag = await wc.executeJavaScript(`(() => {
      const host = document.getElementById('omnibox-grabber-dock');
      const sr = host && host.shadowRoot;
      if (!sr) return JSON.stringify({ error: 'no shadow root' });
      const btns = [...sr.querySelectorAll('.cand')].filter(b => !b.classList.contains('more'));
      return JSON.stringify({
        count: btns.length,
        best: sr.querySelectorAll('.cand.best').length,
        ctx: !!sr.querySelector('.ctx'),
        rows: btns.map(b => {
          const t = b.querySelector('.t');
          return {
            t: t ? t.textContent : '',
            s: (b.querySelector('.s') || {}).textContent || '',
            clipped: b.scrollHeight > b.clientHeight + 2,
            nowrap: t ? getComputedStyle(t).whiteSpace === 'nowrap' : true,
          };
        }),
      });
    })()`);
    const cand = JSON.parse(candDiag);
    if (cand.error || !cand.count) throw new Error(`候选列表未渲染：${candDiag}`);
    if (cand.best !== 1) throw new Error(`候选列表应恰好有 1 个推荐项：${candDiag}`);
    if (!cand.ctx) throw new Error(`候选列表缺少「当前页面」上下文：${candDiag}`);
    for (const row of cand.rows) {
      if (!row.t || !row.s) throw new Error(`候选按钮不是两行标签：${candDiag}`);
      if (/^https?:\/\//.test(row.t)) throw new Error(`候选标题仍是原始 URL：${candDiag}`);
      if (row.clipped || row.nowrap) throw new Error(`候选文字被裁切：${candDiag}`);
    }
    log(`候选列表可读性：${cand.count} 项 · 推荐 ${cand.best} 项 · 页面上下文 + 两行标签无裁切`);

    // ---- P1：自有 pointer 拖放，不经过原生 dragstart --------------------------------
    const beforePicker = new Set(readdirSync(outDir));
    const gesture = JSON.parse(
      await wc.executeJavaScript(`(() => {
      const el = document.getElementById('cover');
      if (!el) return JSON.stringify({ ok:false });
      const r = el.getBoundingClientRect();
      const x = r.left + r.width/2, y = r.top + r.height/2;
      const base = { bubbles:true, cancelable:true, pointerId:7, pointerType:'mouse',
        button:0, buttons:1, isPrimary:true, clientX:x, clientY:y };
      el.dispatchEvent(new PointerEvent('pointerdown', base));
      document.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX:x+32, clientY:y+18 }));
      document.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX:x+32, clientY:y+18, buttons:0 }));
      // 消耗拾取末尾被吞掉的那次 click，避免影响后续用例
      document.dispatchEvent(new MouseEvent('click', { bubbles:true }));
      return JSON.stringify({ ok:true });
    })()`),
    );
    if (!gesture.ok) throw new Error("P1 拾取手势：覆盖层不存在");
    const pickerHit = await waitForContent(beforePicker, expectVideo2);
    log(`P1 自有拾取（覆盖层按住拖动 → 松手即拷贝）：${basename(pickerHit)} · 内容一致`);
    await new Promise((r) => setTimeout(r, 900)); // 越过原生拖放去重窗口

    // ---- P2：HLS 清单 → 3 个分片按序下载 → 整文件落盘 ------------------------------
    const fixtureUrl = wc.getURL();
    const hlsUrl = new URL("/hls/index.m3u8", fixtureUrl).href;
    const beforeHls = new Set(readdirSync(outDir));
    const hlsStart = startStreamGrab(wc, {
      url: hlsUrl,
      pageUrl: fixtureUrl,
      pageTitle: "Grabber E2E HLS",
    });
    if (!hlsStart.ok) throw new Error("HLS 整片拷贝未启动：" + hlsStart.error);
    const hlsPath = await waitForContent(beforeHls, expectHls);
    if (!/\.(?:ts|mp4)$/i.test(hlsPath)) throw new Error(`HLS 输出扩展名异常：${hlsPath}`);
    log(`P2 HLS 整片：${basename(hlsPath)} · 3 分片顺序拼接 · ${statSync(hlsPath).size} B`);

    // ---- P2a：标准 AES-128 HLS → 播放页会话取密钥 → 逐片解密 → 落盘明文 ------------
    // 密钥随清单下发、播放器本来就会用到；这里验证下载器也能走通同一条协议路径。
    const aesExpect = String(process.env.OMNIBOX_GRABBER_E2E_AES || "");
    if (aesExpect) {
      const beforeAes = new Set(readdirSync(outDir));
      const aesStart = startStreamGrab(wc, {
        url: new URL("/hls/aes.m3u8", fixtureUrl).href,
        pageUrl: fixtureUrl,
        pageTitle: "Grabber E2E AES-128",
      });
      if (!aesStart.ok) throw new Error("AES-128 整片拷贝未启动：" + aesStart.error);
      const aesPath = await waitForContent(beforeAes, aesExpect);
      log(`P2a AES-128 解密：${basename(aesPath)} · 3 片解密后明文逐字节一致`);
    }

    // ---- P2：无清单的 DASH / MSE 分片组（B 站形态）--------------------------------
    const dashBase = new URL("/dash/", fixtureUrl).href;
    for (const name of ["init.mp4", "seg-1.m4s", "seg-2.m4s"]) {
      const url = dashBase + name;
      mediaSightings.push({
        url,
        host: new URL(url).host,
        ts: Date.now(),
        wcId: wc.id,
        type: "xhr",
      });
    }
    const found = streamCandidatesFor(wc.id);
    const group = found.groups.find((g) => g.key.includes("/dash/"));
    if (!group || group.count !== 3) {
      throw new Error("分片组嗅探失败：" + JSON.stringify(found.groups));
    }
    const beforeGroup = new Set(readdirSync(outDir));
    const groupStart = startStreamGrab(wc, {
      groupId: group.id,
      pageUrl: fixtureUrl,
      pageTitle: "Grabber E2E DASH",
    });
    if (!groupStart.ok) throw new Error("分片组整片拷贝未启动：" + groupStart.error);
    const groupPath = await waitForContent(beforeGroup, expectGroup);
    log(`P2 分片组整片：${basename(groupPath)} · ${group.count} 片（含 init）· 内容一致`);

    // ---- P2b：无扩展名视频（抖音形态）靠 Content-Type 进入候选 -------------------------
    // 真实故障：抖音 /video/tos/... 路径没有 .mp4，纯 URL 规则漏掉，面板显示
    // 「未检测到视频地址」。这里验证带 contentType 的观察能被识别成直链候选。
    const ctBase = mediaSightings.length;
    const douyinUrl = "https://v26-web.douyinvod.com/abc/video/tos/xyz?a=tok";
    mediaSightings.push({
      url: douyinUrl,
      host: "v26-web.douyinvod.com",
      ts: Date.now(),
      wcId: wc.id,
      type: "media",
      contentType: "video/mp4",
    });
    const ctFound = streamCandidatesFor(wc.id);
    const ctItem = ctFound.items.find((c) => c.url === douyinUrl);
    if (!ctItem || ctItem.playlist) {
      throw new Error("无扩展名视频候选识别失败：" + JSON.stringify(ctFound.items));
    }
    log(`P2b 无扩展名视频（抖音形态）：Content-Type=video/mp4 → 已列入直链候选`);
    mediaSightings.splice(ctBase); // 只移除本用例塞入的观察，不污染后续

    // ---- P3：签名地址重放（播放时记旧 token，点击前页面用新 token 重新请求）----------
    // 真实故障形态：候选面板开着，用户几分钟后才点；此时旧签名已 403。
    // 工具必须在点击那一刻用页面「后来真实发起过」的最新地址重放，而不是硬下旧地址。
    const rotateExpect = String(process.env.OMNIBOX_GRABBER_E2E_ROTATE || "");
    if (rotateExpect) {
      const rotateSightingBase = mediaSightings.length;
      const rotateBase = new URL("/rotate/", fixtureUrl).href;
      const oldUrls = [1, 2, 3].map((i) => `${rotateBase}seg-${i}.ts?token=old`);
      const newUrls = [1, 2, 3].map((i) => `${rotateBase}seg-${i}.ts?token=new`);
      const oldTs = Date.now() - 4000;
      for (const u of oldUrls) {
        mediaSightings.push({ url: u, host: new URL(u).host, ts: oldTs, wcId: wc.id, type: "xhr" });
      }
      const rotated = streamCandidatesFor(wc.id).groups.find((g) => g.key.includes("/rotate/"));
      if (!rotated || rotated.count !== 3) {
        throw new Error(
          "签名轮换分组嗅探失败：" + JSON.stringify(streamCandidatesFor(wc.id).groups),
        );
      }
      // 页面重新缓冲：同一路径带着新签名再次被真实请求
      for (const u of newUrls) {
        mediaSightings.push({
          url: u,
          host: new URL(u).host,
          ts: Date.now(),
          wcId: wc.id,
          type: "xhr",
        });
      }
      const beforeRotate = new Set(readdirSync(outDir));
      const rotateStart = startStreamGrab(wc, {
        groupId: rotated.id,
        pageUrl: fixtureUrl,
        pageTitle: "Grabber E2E 地址重放",
      });
      if (!rotateStart.ok) throw new Error("地址重放整片拷贝未启动：" + rotateStart.error);
      const rotatePath = await waitForContent(beforeRotate, rotateExpect);
      log(`P3 签名地址重放：旧 token 已换成最新地址 · ${basename(rotatePath)} 内容逐字节一致`);
      mediaSightings.splice(rotateSightingBase); // 只移除本用例塞入的观察
    }

    // ---- P4：播放期字节缓存 → 签名全部过期仍能保存 + 断点续传 ----------------------
    // 真实长期故障：播放后隔了很久才点，所有签名都已 403。第 1 期只能靠页面重新
    // 发起请求重放；第 2 期把播放时取到的字节留在本机，命中后完全不发网络请求。
    const cacheExpect = String(process.env.OMNIBOX_GRABBER_E2E_CACHE || "");
    if (cacheExpect) {
      const cache = getPlaybackCache();
      const cacheBase = new URL("/cache/", fixtureUrl).href;
      const live = (i) => `${cacheBase}seg-${i}.ts?token=live`;
      const expired = (i) => `${cacheBase}seg-${i}.ts?token=expired`;
      const addSightings = (urls) => {
        const base = mediaSightings.length;
        // 全部用同一个 ts：避免 refreshGroup 把「刚塞进去的观察」误当成后来重播的新地址
        const ts = Date.now();
        for (const u of urls) {
          mediaSightings.push({ url: u, host: new URL(u).host, ts, wcId: wc.id, type: "xhr" });
        }
        return base;
      };

      // (0) 真实链路：页面加载时 onCompleted 监听器应已自动镜像过媒体分片。
      // 这里只统计 mirrorMediaSegment 的成功次数，不含整片拷贝的缓存回写，
      // 因此能证明「浏览器事件 → 镜像队列 → 本机字节」在生产代码里确实接通。
      if (deps.mirrorSuccesses < 1) {
        throw new Error("页面加载期间 onCompleted 未触发任何播放期镜像（webContentsId 可能缺失）");
      }
      log(`P4 onCompleted 监听：页面资源已自动镜像 ${deps.mirrorSuccesses} 片到本机缓存`);

      // (1) 模拟页面播放：播放器取到分片后，主进程把字节镜像到会话缓存
      cache.clear();
      const mirrored = [];
      for (const i of [1, 2, 3]) mirrored.push(await mirrorMediaSegment(live(i), wc.id));
      if (!mirrored.every(Boolean)) {
        throw new Error(`播放期镜像未全部写入缓存：${JSON.stringify(mirrored)}`);
      }
      if (cache.stats().entries !== 3) {
        throw new Error(`播放期缓存条目数异常：${JSON.stringify(cache.stats())}`);
      }
      log(`P4 播放期镜像：${cache.stats().entries} 片已落本机缓存 · ${cache.stats().bytes} B`);

      // (2) 三条签名全部过期（服务器一律 403），仍应靠缓存完整落盘
      const offlineBase = addSightings([1, 2, 3].map(expired));
      const cachedGroup = streamCandidatesFor(wc.id).groups.find((g) => g.key.includes("/cache/"));
      if (!cachedGroup || cachedGroup.count !== 3) {
        throw new Error(
          "缓存候选分组嗅探失败：" + JSON.stringify(streamCandidatesFor(wc.id).groups),
        );
      }
      if (cachedGroup.cached !== 3 || !cachedGroup.cacheComplete) {
        throw new Error(`候选未回传缓存命中数：${JSON.stringify(cachedGroup)}`);
      }
      const beforeOffline = new Set(readdirSync(outDir));
      const offlineStart = startStreamGrab(wc, {
        groupId: cachedGroup.id,
        pageUrl: fixtureUrl,
        pageTitle: "Grabber E2E 缓存离线保存",
      });
      if (!offlineStart.ok) throw new Error("缓存离线保存未启动：" + offlineStart.error);
      const offlinePath = await waitForContent(beforeOffline, cacheExpect);
      log(`P4 签名全部过期仍可保存：${basename(offlinePath)} · 3 片全部命中缓存，内容逐字节一致`);
      mediaSightings.splice(offlineBase);

      // (3) 断点续传：只缓存前 2 片，第 3 片走网络；已缓存片不得重复下载
      cache.clear();
      for (const i of [1, 2]) {
        if (!(await mirrorMediaSegment(live(i), wc.id))) throw new Error(`第 ${i} 片镜像失败`);
      }
      const resumeBase = addSightings([expired(1), expired(2), `${cacheBase}seg-3.ts?token=live3`]);
      const resumeGroup = streamCandidatesFor(wc.id).groups.find((g) => g.key.includes("/cache/"));
      if (!resumeGroup || resumeGroup.count !== 3 || resumeGroup.cached !== 2) {
        throw new Error(
          "断点续传分组缓存数异常：" + JSON.stringify(streamCandidatesFor(wc.id).groups),
        );
      }
      const hitsBefore = cache.stats().hits;
      const beforeResume = new Set(readdirSync(outDir));
      const resumeStart = startStreamGrab(wc, {
        groupId: resumeGroup.id,
        pageUrl: fixtureUrl,
        pageTitle: "Grabber E2E 断点续传",
      });
      if (!resumeStart.ok) throw new Error("断点续传未启动：" + resumeStart.error);
      const resumePath = await waitForContent(beforeResume, cacheExpect);
      if (cache.stats().entries !== 3) {
        throw new Error(`断点续传未把缺失片补进缓存：${JSON.stringify(cache.stats())}`);
      }
      if (cache.stats().hits - hitsBefore < 2) {
        throw new Error(`断点续传未复用已缓存分片：${JSON.stringify(cache.stats())}`);
      }
      log(`P4 断点续传：2 片命中缓存 + 1 片走网络 · ${basename(resumePath)} 内容逐字节一致`);
      mediaSightings.splice(resumeBase);
    }

    // ---- P2：加密分片明确拒绝，不把错误页 / 密文当原文件存下来 -----------------------
    // UI 的 grabberItems 会从本地持久化恢复上轮记录，取数组首项不可靠；
    // 改为直接调用 assembleStream 取异常，并同时验证入口链路不会落盘。
    const expectAssembleError = async (payload, label, pattern) => {
      let msg = "";
      try {
        await assembleStream(payload, { pageUrl: fixtureUrl }, deps.nextGrabSeq(), () => {}, {});
      } catch (err) {
        msg = String(err?.message || err);
      }
      if (!pattern.test(msg)) throw new Error(`${label} 未给出明确失败提示：${msg}`);
      return msg;
    };
    const assertRejectedNoFile = async (label, payload, pattern) => {
      const before = new Set(readdirSync(outDir));
      const start = startStreamGrab(wc, { ...payload, pageUrl: fixtureUrl, pageTitle: label });
      if (!start.ok) throw new Error(`${label} 未启动：${start.error}`);
      const msg = await expectAssembleError(payload, label, pattern);
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const extra = readdirSync(outDir).filter((f) => {
          if (before.has(f)) return false;
          try {
            return statSync(join(outDir, f)).isFile();
          } catch {
            return false;
          }
        });
        if (extra.length) throw new Error(`${label} 不应落盘，却产生：${extra.join(", ")}`);
        await new Promise((r) => setTimeout(r, 120));
      }
      log(`P2 ${label}：不落盘 · 「${msg.slice(0, 90)}」`);
    };

    const encUrl = new URL("/hls/encrypted.m3u8", fixtureUrl).href;
    await assertRejectedNoFile("加密 HLS", { url: encUrl }, /加密/);

    // ---- P2b：清单被当成分片（真实故障：11 份 m3u8 拼成打不开的 .mp4）-------------
    const plA = new URL("/hls/index.m3u8", fixtureUrl).href;
    const plB = new URL("/hls/images.m3u8", fixtureUrl).href;
    for (const u of [plA, plB]) {
      mediaSightings.push({
        url: u,
        host: new URL(u).host,
        ts: Date.now(),
        wcId: wc.id,
        type: "xhr",
      });
    }
    const candGroups = streamCandidatesFor(wc.id).groups;
    if (candGroups.some((g) => /\.m3u8/.test(g.sample || ""))) {
      throw new Error("清单 URL 仍被聚成分片组：" + JSON.stringify(candGroups));
    }

    // ---- P2c：图片序列不能被聚成「★ 完整视频」候选（2026-11-16 真实故障）--------
    // 6 条带 seg-N 序号的 jpg / vtt 地址曾被标成「fMP4 分片组 · 6 片 · 推荐」，
    // 用户点「整片拷贝」后才会被 onlyMediaSegments 剔空，界面只剩「失败 · 0 B」。
    const fakeUrls = [
      "/imgs/seg-1.jpg",
      "/imgs/seg-2.jpg",
      "/imgs/seg-3.png",
      "/imgs/seg-4.webp",
      "/imgs/seg-5.jpg",
      "/imgs/seg-6.vtt",
    ].map((p) => new URL(p, fixtureUrl).href);
    const sightingBase = mediaSightings.length;
    for (const u of fakeUrls) {
      mediaSightings.push({
        url: u,
        host: new URL(u).host,
        ts: Date.now(),
        wcId: wc.id,
        type: "xhr",
      });
    }
    const withFake = streamCandidatesFor(wc.id);
    mediaSightings.splice(sightingBase); // 只移除本用例塞入的观察，不污染后续
    if (withFake.groups.some((g) => /\/imgs\//.test(g.sample || ""))) {
      throw new Error("图片序列仍被列成分片组候选：" + JSON.stringify(withFake.groups));
    }
    if (!Number.isFinite(withFake.skippedGroups) || withFake.skippedGroups < 1) {
      throw new Error("被剔除的非视频分组数量未回传给 UI：" + JSON.stringify(withFake));
    }
    log(`P2c 假分片组：候选已过滤 · skippedGroups=${withFake.skippedGroups}`);

    // 直接构造一个历史版本里会出现的「全是清单」的组，验证 groupId 路径也拦得住
    streamGroups.set("e2e-fake-playlists", { urls: [plA, plB], kind: "fmp4", ts: Date.now() });
    await assertRejectedNoFile(
      "清单伪装的分片组",
      { groupId: "e2e-fake-playlists" },
      /该分片组只有/,
    );

    // 图片序列清单：解析出 2 个 .jpg，必须在下载前被剔除并明确报错
    await assertRejectedNoFile("图片序列清单", { url: plB }, /该HLS 清单只有/);

    // ---- P2e：伪装成 .jpg 的 MPEG-TS 分片清单，必须能整片拷出来 --------------------
    // 真实故障（2026-11-22 · rerege.tattoo 商品视频）：清单分片全叫 i0.jpg…i239.jpg，
    // Content-Type 也是 image/jpeg，但字节是标准 TS。只看扩展名会整批误杀成
    // 「只有图片 / 清单 / 字幕」，用户永远拷不出这个视频。
    const disguisedExpect = String(process.env.OMNIBOX_GRABBER_E2E_DISGUISED || "");
    if (disguisedExpect) {
      const beforeDis = new Set(readdirSync(outDir));
      const disStart = startStreamGrab(wc, {
        url: new URL("/hls/disguised.m3u8", fixtureUrl).href,
        pageUrl: fixtureUrl,
        pageTitle: "Grabber E2E 伪装TS",
      });
      if (!disStart.ok) throw new Error("伪装 TS 整片拷贝未启动：" + disStart.error);
      // 期望内容用 base64 传：TS 是二进制，文本通道会失真。
      const disPath = await waitForBytes(beforeDis, Buffer.from(disguisedExpect, "base64"));
      log(
        `P2e 伪装成 .jpg 的 TS 分片：${basename(disPath)} · ${statSync(disPath).size} B · 整片落盘成功`,
      );
    }

    // 失败诊断：分片取不到时，错误信息必须带上 host / 文件名与重试次数，
    // 否则用户又只能看到「第 2/12 个分片下…」这种半句话。
    const missingUrl = new URL("/__grabber_missing__.ts", fixtureUrl).href;
    let diagErr = "";
    try {
      await downloadSegments([missingUrl], { pageUrl: fixtureUrl }, () => {});
    } catch (err) {
      diagErr = String(err?.message || err);
    }
    if (
      !/__grabber_missing__/.test(diagErr) ||
      !/127\.0\.0\.1/.test(diagErr) ||
      !/重试 3 次/.test(diagErr)
    ) {
      throw new Error(`下载失败信息缺少地址或重试次数：${diagErr}`);
    }
    log(`失败诊断：${diagErr.slice(0, 130)}`);

    // ---- P2d：停滞看门狗（真实故障：长视频首字节前就卡死 / 下一半断流，界面一直停在 0 B）---
    // 触发一个永远不返回字节的整片拷贝，验证它在 STALL_MS 内被主动中止并给出明确提示，
    // 而不是傻等总预算超时（长视频总预算会被放宽到 30 分钟）。
    const hangUrl = new URL("/hls/hang.m3u8", fixtureUrl).href;
    const beforeHang = new Set(readdirSync(outDir));
    const hangStart = startStreamGrab(wc, {
      url: hangUrl,
      pageUrl: fixtureUrl,
      pageTitle: "Grabber E2E Stall",
    });
    if (!hangStart.ok) throw new Error("停滞看门狗用例未启动：" + hangStart.error);
    const stallMs = Number(process.env.OMNIBOX_STREAM_STALL_MS || 120000);
    const hangDeadline = Date.now() + stallMs + 4000;
    let hangReason = "";
    let hangRemoved = false;
    while (Date.now() < hangDeadline) {
      const extra = readdirSync(outDir).filter((f) => {
        if (beforeHang.has(f)) return false;
        try {
          return statSync(join(outDir, f)).isFile();
        } catch {
          return false;
        }
      });
      if (extra.length) throw new Error(`停滞用例不应落盘，却产生：${extra.join(", ")}`);
      const t = streamTasks.get(hangStart.id);
      if (!t) {
        hangRemoved = true;
        break;
      }
      if (t.reason) hangReason = t.reason; // 还没被 finally 删除前，先记下中止原因
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!hangRemoved) throw new Error("停滞看门狗未在 STALL_MS 内中止挂起任务");
    if (hangReason && hangReason !== "stalled") {
      throw new Error(`挂起任务被非停滞原因中止：${hangReason}`);
    }
    log(`P2d 停滞看门狗：挂起任务在 ${Math.round(stallMs / 1000)}s 内被主动中止（未落盘）`);

    // 关闭模式后，注入的 draggable 与标记必须恢复原状
    saveGrabberConfig({ enabled: false });
    broadcastToViews("grabber:state-changed", { enabled: false });
    sendToUI("omnibox:grabber-state", { enabled: false });
    await new Promise((r) => setTimeout(r, 300));
    const restored = JSON.parse(
      await wc.executeJavaScript(`(() => {
      const v = document.getElementById('vid'), p = document.getElementById('player');
      return JSON.stringify({
        video: v.draggable, videoMarked: v.hasAttribute('data-omnibox-video-drag'),
        container: p.draggable, containerMarked: p.hasAttribute('data-omnibox-video-drag'),
      });
    })()`),
    );
    log(`关闭后恢复：${JSON.stringify(restored)}`);
    if (restored.video !== false || restored.videoMarked || restored.containerMarked) {
      throw new Error("关闭拷贝模式后 draggable 未恢复");
    }

    log("结论：PASS（可拖性 + P1 自有拾取 + 原图 / 原视频 / HLS / 分片组整片落盘）");
  } finally {
    saveGrabberConfig({ dir: prev.dir, enabled: prev.enabled });
    broadcastToViews("grabber:state-changed", { enabled: prev.enabled });
    sendToUI("omnibox:grabber-state", { enabled: prev.enabled });
    void applyProxy(readProxySetting());
  }
}
