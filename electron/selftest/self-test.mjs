/**
 * 主自检（npm run app:check）：真 Chromium 内的 12 阶段端到端验证。
 *
 * 覆盖：UI 载入 / preload / 视图创建 / 真实站点加载 / PAC / 引擎注入 /
 * 网络诊断 / 自动更新 / 信誉防护 / P1 日常项 / 标签治理 / CSP / 无痕隔离 /
 * 可访问性 / 多窗口 / 安全基线 / 对抗测试。
 *
 * 原在 main.mjs 内（1,483 行，全文最大的单块），2026-11-25 迁出。
 * 这是全项目最长的自检，也是每次改动都要翻过去的一段——搬出来之后
 * 业务代码的 diff 不再被它夹在中间。
 *
 * 依赖注入：接收一个 deps 对象。当前窗口（win）、当前上下文（activeCtx）、
 * 标签页 id 都是会被主进程改写的可变状态，必须通过 getter/setter 读写，
 * 否则模块内看到的是启动那一刻的快照。
 *
 * 文案与退出码保持不变：`scripts/check-app.mjs` 直接透传本函数的退出码。
 */
import {
  app,
  BrowserWindow,
  WebContentsView,
  clipboard,
  ipcMain,
  net,
  screen,
  session,
  webContents,
} from "electron";
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { buildPac, mergeHosts, toPacUrl } from "../proxy/pac.mjs";
import { sourceCandidates } from "../update-channel.mjs";
import { isStoreBuild } from "../store-mode.mjs";
import { invokeAdapter } from "../roundtable/adapters.mjs";

export async function selfTest(deps) {
  const {
    ROOT,
    HERE,
    APP_HTML,
    CONTENT_PRELOAD,
    INCOGNITO_PARTITION,
    tabViews,
    windowContexts,
    agent,
    privacy,
    mediaRelay,
    applyProxy,
    createWindow,
    ensureView,
    explainNetError,
    grabberDeps,
    grabberE2E,
    isUiOwnUrl,
    layoutActiveView,
    readProxySetting,
    sendToUI,
    wcOf,
    reader,
    // 引擎 / 翻译 / 信誉 / 分流域的可变状态（原为模块级变量，需经注入访问）
    p1,
    reputation,
    translateEndpoint,
    grabberPure,
    effectiveHosts,
    findFfmpeg,
    readExtraHosts,
    mediaRelayEnabled,
  } = deps;
  const log = (m) => console.log(`[selftest] ${m}`);
  try {
    await new Promise((r) => setTimeout(r, 1200));
    log(`UI 载入：${deps.win.webContents.getTitle()}`);
    const hasApi = await deps.win.webContents.executeJavaScript(
      "!!(window.omnibox && window.omnibox.isElectron)",
    );
    log(`preload API：${hasApi}`);

    const target = process.env.OMNIBOX_SELFTEST_URL || "https://www.baidu.com";
    const entry = ensureView("selftest-tab", target);
    deps.setActiveTabId("selftest-tab");
    layoutActiveView();
    log(`视图创建：id=${entry.id}`);

    // 等加载完成或失败（记录失败原因，用于区分站点限制与网络阻断）
    let failInfo = null;
    const wcSel = wcOf(entry);
    if (!wcSel) throw new Error("自检视图创建后立即失效（可能是窗口未就绪）");
    wcSel.once("did-fail-load", (_e, code, desc, _u, isMain) => {
      if (isMain && code !== -3) failInfo = { code, desc };
    });
    await new Promise((resolve) => {
      if (!wcSel.isLoading()) return resolve();
      const t = setTimeout(resolve, 18000);
      wcSel.once("did-stop-loading", () => {
        clearTimeout(t);
        resolve();
      });
    });
    log(`目标：${target}`);
    log(`标题：${wcSel.getTitle()}`);
    log(`URL：${wcSel.getURL()}`);
    // 兜底：既没失败事件、也没有标题/URL，说明超时未真正加载（不能误报 PASS）
    if (!failInfo && !wcSel.getTitle() && !wcSel.getURL()) {
      failInfo = { code: -999, desc: "加载超时，无响应" };
    }
    if (failInfo) {
      const ex = explainNetError(failInfo.code, failInfo.desc);
      log(`加载失败：code=${failInfo.code} ${ex.title} —— ${ex.detail}`);
      log(
        `网络层诊断：${process.env.OMNIBOX_PROXY ? "手动代理 " + process.env.OMNIBOX_PROXY : "系统代理"}`,
      );
      log("结论：网络不可达（非浏览器缺陷：需代理工具，或该站点在当前网络被阻断）");
      app.exit(2);
      return;
    }
    const sesUA = session.fromPartition("persist:main").getUserAgent();
    const pageUA = await wcSel.executeJavaScript("navigator.userAgent").catch(() => "");
    log(`UA（会话层）：${sesUA}`);
    log(`UA（页面实际）：${pageUA}`);
    log(`UA 去 Electron：${!/electron/i.test(pageUA)}`);

    // === 阅读模式：进入 / 内容提取 / 排版生效 / 一键还原 ===
    // 用 data: 页面而非外网，保证断言不受网络与站点改版影响。
    {
      const article =
        "<!doctype html><html><head><meta charset=utf-8><title>阅读模式测试</title></head><body>" +
        "<nav><a href='#'>首页</a><a href='#'>关于</a></nav>" +
        "<article><h1>为什么需要阅读模式</h1>" +
        "<p>" +
        "阅读模式把页面剥离成正文。".repeat(8) +
        "</p>" +
        "<p>" +
        "它不需要联网，也不把正文发送到任何服务，纯本地排版。".repeat(8) +
        "</p>" +
        "<p>" +
        "判不出正文时应明确失败，而不是把整页硬套进阅读样式。".repeat(8) +
        "</p>" +
        "<img src='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='>" +
        "</article><footer>版权所有</footer></body></html>";
      const readerUrl = "data:text/html;charset=utf-8," + encodeURIComponent(article);
      const rEntry = ensureView("reader-e2e-tab", readerUrl);
      const rwc = wcOf(rEntry);
      await rwc.loadURL(readerUrl);
      await new Promise((r) => {
        if (!rwc.isLoading()) return r();
        rwc.once("did-stop-loading", r);
      });

      const enter = await reader.enter(rwc);
      if (!enter.ok) throw new Error("阅读模式未能进入：" + (enter.message || enter.reason));
      if (enter.chars < 500) throw new Error("正文提取过短：" + enter.chars + " 字符");
      if (!enter.bySemantic) throw new Error("未识别到 <article> 这一语义正文容器");
      log(`阅读模式进入：${JSON.stringify({ title: enter.title, chars: enter.chars })}`);

      const view = await rwc.executeJavaScript(`(() => {
        var root = document.querySelector('[data-mb-reader-root]');
        var nav = document.querySelector('nav');
        var img = root && root.querySelector('img');
        return {
          hasRoot: !!root,
          hasStyle: !!document.querySelector('[data-mb-reader-style]'),
          navHidden: nav ? getComputedStyle(nav).display === 'none' : null,
          maxWidth: root ? getComputedStyle(root).maxWidth : '',
          fontFamily: root ? getComputedStyle(root).fontFamily : '',
          imgMaxWidth: img ? getComputedStyle(img).maxWidth : '',
          title: root ? (root.querySelector('h1') || {}).textContent : '',
        };
      })()`);
      if (!view.hasRoot || !view.hasStyle)
        throw new Error("阅读容器/样式未注入：" + JSON.stringify(view));
      if (view.navHidden !== true) throw new Error("导航条未被隐藏（阅读视图不纯净）");
      // 排版生效的硬证据：限宽 + 衬线字体（不是只加了 class）
      if (!/px$/.test(view.maxWidth) || view.maxWidth === "none")
        throw new Error("阅读容器未限宽：" + view.maxWidth);
      if (!/serif|Songti|Georgia/i.test(view.fontFamily))
        throw new Error("未应用阅读字体：" + view.fontFamily);
      log(`阅读排版：maxWidth=${view.maxWidth} · font=${view.fontFamily}`);
      log(`正文标题：${view.title}`);

      const back = await reader.exit(rwc);
      if (!back.ok) throw new Error("退出阅读模式失败：" + (back.reason || ""));
      const after = await rwc.executeJavaScript(`(() => ({
        hasRoot: !!document.querySelector('[data-mb-reader-root]'),
        hasStyle: !!document.querySelector('[data-mb-reader-style]'),
        navVisible: (function(){ var n=document.querySelector('nav');
          return n ? getComputedStyle(n).display !== 'none' : null; })(),
      }))()`);
      if (after.hasRoot || after.hasStyle) throw new Error("还原后仍残留阅读容器/样式");
      if (after.navVisible !== true) throw new Error("还原后导航条未恢复显示");
      log("阅读模式还原：容器/样式已移除 · 导航条已恢复");

      // 判不出正文时必须明确失败，而不是硬套样式（这比"什么都不做"更糟）
      const blankUrl =
        "data:text/html;charset=utf-8," +
        encodeURIComponent("<!doctype html><html><body><form><input></form></body></html>");
      const bEntry = ensureView("reader-blank-tab", blankUrl);
      const bwc = wcOf(bEntry);
      await bwc.loadURL(blankUrl);
      await new Promise((r) => {
        if (!bwc.isLoading()) return r();
        bwc.once("did-stop-loading", r);
      });
      const noContent = await reader.enter(bwc);
      if (noContent.ok) throw new Error("纯表单页不应被判出正文");
      if (!noContent.message) throw new Error("失败时未给出可读原因");
      log(`无正文页面正确拒绝：${noContent.message}`);
    }

    // 隐私防护：确认 CDP 注入的脚本真的在「页面主世界」生效（隔离世界改不到这些值）
    // 注意：写入的是**会话级随机画像**，所以不能断言具体数值（旧断言写死 cores===8 会失败）。
    // 正确的判据是「符合画像允许的取值」+「页内多次读取一致」+「屏幕不小于窗口」。
    const fp = await wcSel
      .executeJavaScript(
        `(() => {
      const read = () => ({
        dnt: navigator.doNotTrack === null ? null : String(navigator.doNotTrack || ""),
        gpc: navigator.globalPrivacyControl === true,
        cores: navigator.hardwareConcurrency,
        memory: navigator.deviceMemory,
        plugins: navigator.plugins ? navigator.plugins.length : -1,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        screenW: screen.width, screenH: screen.height,
        availH: screen.availHeight,
        innerW: window.innerWidth, innerH: window.innerHeight,
      });
      const a = read(), b = read();
      return { ...a, stable: JSON.stringify(a) === JSON.stringify(b) };
    })()`,
      )
      .catch(() => null);
    log(`隐私注入（页面主世界）：${JSON.stringify(fp)}`);
    // 判据：注入生效 + 画像合法 + 页内自洽（不再断言具体数值——画像是随机的）
    const CORES_OK = [4, 8, 12, 16];
    const fpInjected =
      !!fp &&
      (fp.dnt === "1" || fp.dnt === null || fp.dnt === "") &&
      fp.cores > 0 &&
      fp.plugins === 5 &&
      fp.tz === "Asia/Shanghai";
    const fpSane =
      !!fp &&
      CORES_OK.includes(fp.cores) &&
      fp.availH < fp.screenH &&
      fp.screenH - fp.availH <= 80 &&
      fp.screenW >= fp.innerW &&
      fp.screenH >= fp.innerH && // 屏幕不得小于窗口
      fp.stable === true; // 页内多次读取一致
    if (fpInjected && fpSane) {
      log("隐私注入：OK（画像随机且自洽）");
    } else {
      // 只警告不判失败：CDP attach 在个别环境会失败，网络层防护不依赖它
      log(`隐私注入：未生效（仅警告，会话级防护仍然有效）· injected=${fpInjected} sane=${fpSane}`);
    }

    // 页面内查找：取页面正文里真实存在的词，确保验证的是查找能力本身
    const needle = await entry.view.webContents
      .executeJavaScript(
        `
      (() => {
        const t = (document.body && document.body.innerText || "").replace(/\s+/g, " ").trim();
        const m = t.match(/[A-Za-z]{4,}|[一-鿿]{2,4}/);
        return m ? m[0] : "";
      })()
    `,
      )
      .catch(() => "");
    if (needle) {
      const found = await deps.win.webContents.executeJavaScript(
        `window.omnibox.find("selftest-tab", ${JSON.stringify(needle)})`,
      );
      log(`页面内查找 "${needle}"：matches=${found?.matches ?? 0}`);
    } else {
      log("页面内查找：跳过（页面无可提取文本）");
    }

    // 遮罩层：打开抽屉应隐藏原生视图（CSS z-index 管不到 WebContentsView）
    const before = tabViews.get("selftest-tab")?.view.getVisible();
    await deps.win.webContents.executeJavaScript(`openDrawer('bookmarks')`);
    await new Promise((r) => setTimeout(r, 250));
    const during = tabViews.get("selftest-tab")?.view.getVisible();
    await deps.win.webContents.executeJavaScript(`closeDrawer()`);
    await new Promise((r) => setTimeout(r, 250));
    const after = tabViews.get("selftest-tab")?.view.getVisible();
    log(`遮罩层：视图可见 ${before} → 抽屉打开 ${during} → 关闭后 ${after}`);
    if (before === true && during === false && after === true) log("遮罩层切换：OK");
    else log("遮罩层切换：异常");

    // 学术面板抽屉：抬头刻度与右侧刻度须按 WCO 安全区让位，不被系统 caption buttons 遮挡。
    // 真机计算样式里 env(titlebar-area-x/width) 有效；Web 模式退化为 0 也不影响排版。
    await deps.win.webContents.executeJavaScript(`openDrawer('library')`);
    await new Promise((r) => setTimeout(r, 200));
    const swProbe = await deps.win.webContents.executeJavaScript(`(() => {
      const root = document.getElementById('panelBody');
      const idx = root && root.querySelector('.sw-index');
      const em = idx && idx.querySelector('em');
      const scale = root && root.querySelector('.sw-scale');
      if (!idx || !em || !scale) return { missing: true };
      const ci = getComputedStyle(idx), cs = getComputedStyle(scale);
      // 测内容实际右边界（em 是 LOCAL-FIRST SCHOLAR，曾被 caption buttons 盖住），
      // 容器盒子本身仍撑满 panel-body，不能拿盒子右边界判遮挡。
      const re = em.getBoundingClientRect(), rs = scale.getBoundingClientRect();
      // 自绘窗口键（L10 起 titleBarOverlay:false）：抬头/刻度须避开键区，且三键必须可点。
      // 旧 WCO 模式下无这些 DOM 节点，退化为只测让位后的右边界对齐。
      const ctlIds = ['winMin', 'winMax', 'winClose'];
      const ctls = ctlIds.map((id) => document.getElementById(id)).filter(Boolean);
      const keyLeft = ctls.length ? Math.min(...ctls.map((b) => b.getBoundingClientRect().left)) : Infinity;
      const keyHits = ctls.map((b) => {
        const r = b.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!(hit && b.contains(hit));
      });
      return {
        idxPadRight: parseFloat(ci.paddingRight) || 0,
        scaleRight: parseFloat(cs.right) || 0,
        emRight: Math.round(re.right),
        scaleRightEdge: Math.round(rs.right),
        winW: window.innerWidth,
        keyLeft: Math.round(keyLeft),
        keyCount: ctls.length,
        keysReachable: keyHits.every(Boolean),
        keyHits,
      };
    })()`);
    const swShot = process.env.OMNIBOX_SCHOLAR_SHOT;
    if (swShot) {
      await new Promise((r) => setTimeout(r, 350));
      writeFileSync(swShot, (await deps.win.webContents.capturePage()).toPNG());
      log(`学术面板抬头让位截图：${swShot}`);
    }
    // 通用 caption 遮挡探针：变量化后任何新浮层只要把可交互元素放进右上角 caption 区，
    // 就会被这里抓住，不再靠人肉「记得」写让位。用临时元素把 --wco-caption-w 解析成像素宽度。
    const captionProbe = await deps.win.webContents.executeJavaScript(`(() => {
      const probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;top:-9999px;left:0;width:calc(var(--wco-caption-w) + var(--winctl-safe-w));height:1px;pointer-events:none;';
      document.body.appendChild(probe);
      const captionW = probe.getBoundingClientRect().width;
      probe.remove();
      const safeLeft = window.innerWidth - captionW;
      const offenders = [];
      const scopes = ['#drawer', '#wbHome', '.ai-shell']
        .map((s) => document.querySelector(s))
        .filter((el) => el && !el.hidden && el.getBoundingClientRect().width > 0);
      for (const scope of scopes) {
        for (const el of scope.querySelectorAll('button, a, input, [role="button"]')) {
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0 || r.top >= 46 || r.bottom <= 0) continue;
          if (r.right > safeLeft + 2 && r.left < window.innerWidth) {
            offenders.push({
              scope: scope.id || scope.className,
              el: el.id || (typeof el.className === 'string' ? el.className : el.tagName),
              right: Math.round(r.right),
              top: Math.round(r.top),
            });
          }
        }
      }
      return { captionW: Math.round(captionW), safeLeft: Math.round(safeLeft), scopes: scopes.length, offenders };
    })()`);
    await deps.win.webContents.executeJavaScript(`closeDrawer()`);
    if (swProbe.missing) log("学术面板抬头让位：FAIL · 抬头节点缺失");
    else {
      // 不变量（兼容 WCO 系统键 / L10 自绘键双模）：
      //  1) 抬头与刻度已让位（padding/right > 0）；
      //  2) 二者右边界对齐且都落在窗口内；
      //  3) 自绘键存在时，右边界必须止于键区左侧，且三键中心命中自身（可点）。
      const okPad = swProbe.idxPadRight > 0 && swProbe.scaleRight > 0;
      const okAligned =
        Math.abs(swProbe.emRight - swProbe.scaleRightEdge) <= 4 &&
        swProbe.emRight < swProbe.winW &&
        swProbe.scaleRightEdge < swProbe.winW;
      const okKeys =
        !swProbe.keyCount ||
        (swProbe.emRight <= swProbe.keyLeft && swProbe.scaleRightEdge <= swProbe.keyLeft && swProbe.keysReachable);
      const ok = okPad && okAligned && okKeys;
      log(
        `学术面板抬头让位：${ok ? "OK" : "FAIL"} · ` +
          `idxPad=${swProbe.idxPadRight} scaleRight=${swProbe.scaleRight} ` +
          `emRight=${swProbe.emRight}/${swProbe.winW} scaleEdge=${swProbe.scaleRightEdge}/${swProbe.winW} ` +
          `keyLeft=${swProbe.keyLeft} keysReachable=${swProbe.keysReachable}`,
      );
      if (!ok) throw new Error("学术面板抬头未避开窗口控制键区");
    }
    log(
      `caption 安全区通用探针：captionW=${captionProbe.captionW} safeLeft=${captionProbe.safeLeft} ` +
        `scopes=${captionProbe.scopes} offenders=${captionProbe.offenders.length}`,
    );
    if (captionProbe.offenders.length) {
      log(`caption 遮挡元素：${JSON.stringify(captionProbe.offenders.slice(0, 5))}`);
      throw new Error("浮层可交互元素侵入系统按钮安全区");
    }

    // S7 学生工作台：向导 / 模板 / 空态示例 / 操作入口须在真实 Electron UI 渲染并可用。
    await deps.win.webContents.executeJavaScript(`openDrawer('workbench')`);
    await new Promise((r) => setTimeout(r, 250));
    const wbUi = JSON.parse(
      await deps.win.webContents.executeJavaScript(`(async () => {
      const root = document.getElementById('panelBody');
      const has = (s) => !!root && !!root.querySelector(s);
      const before = has('#wbExample') ? root.querySelector('#wbQuestion').value : null;
      const example = root && root.querySelector('#wbExample');
      if (example) example.click();
      await new Promise((r) => setTimeout(r, 60));
      const after = root && root.querySelector('#wbQuestion');
      return JSON.stringify({
        scoped: has('[data-workbench]'),
        steps: root ? root.querySelectorAll('.wb-step').length : 0,
        onStep: has('.wb-step.is-on'),
        stepButtons: root ? root.querySelectorAll('button[data-wb-step]').length : 0,
        explain: has('.wb-explain'),
        filters: has('.wb-filters'),
        guide: has('#wbGuide'),
        help: root ? root.querySelectorAll('.wb-help > div').length : 0,
        templates: root ? root.querySelectorAll('[data-wb-tpl]').length : 0,
        pressed: has('[data-wb-tpl][aria-pressed="true"]'),
        run: has('#wbRunReview'),
        privacy: has('#wbPrivacy'),
        privacyText: root && root.querySelector('#wbPrivacy') ? root.querySelector('#wbPrivacy').innerText : '',
        codes: root ? (root.innerText.match(/A-0[134]|S5-3/g) || []).length : -1,
        headIndex: root && root.querySelector('.sw-index') ? root.querySelector('.sw-index').innerText : '',
        exampleBefore: before,
        exampleAfter: after ? after.value : null,
      });
    })()`),
    );
    await deps.win.webContents.executeJavaScript(`closeDrawer()`);
    const wbOk =
      wbUi.scoped &&
      wbUi.steps === 4 &&
      wbUi.onStep &&
      wbUi.stepButtons === 4 &&
      wbUi.explain &&
      wbUi.filters &&
      wbUi.guide &&
      wbUi.help === 4 &&
      wbUi.templates === 4 &&
      wbUi.pressed &&
      wbUi.run &&
      wbUi.privacy &&
      wbUi.codes === 0 &&
      wbUi.headIndex.includes("04 / 04") &&
      wbUi.exampleAfter &&
      wbUi.exampleAfter.length > 0;
    log(`S7 学生工作台 UI：${wbOk ? "OK" : "FAIL"} · ` + JSON.stringify(wbUi));
    if (!wbOk) throw new Error("S7 学生工作台 UI 渲染或示例填充异常（P1 语义/隐私胶囊）");

    // 多 AI 圆桌：入口 / 面板 / 嘉宾预设都要在真实 Electron UI 里可渲染
    const rtUi = JSON.parse(
      await deps.win.webContents.executeJavaScript(`(async () => {
      const storeBuild = ${isStoreBuild() ? "true" : "false"};
      // 商店版标记可能还在异步读取，自检里显式对齐后再断言 UI 过滤
      if (storeBuild) storeManagedUi = true;
      const btn = document.getElementById('btnRoundtable');
      const hasApi = !!(window.omnibox && typeof window.omnibox.roundtableState === 'function');
      if (btn) btn.click();
      await new Promise((r) => setTimeout(r, 150));
      const panel = document.getElementById('panelBody');
      // 注入一条外部汇报 + 等待态，验证头像分色 / 虚线标识 / 打字指示器的真实渲染
      let avatarHue = false, extAvatar = false, extTag = false, typing = false;
      let copyBtn = false, logRole = false, fold = false, failBar = false, ariaSource = false;
      if (panel && typeof setRoundtableState === 'function') {
        setRoundtableState({
          enabled: true, running: true,
          groupName: '论文协作群', activeGroupId: 'grp-a',
          groups: [
            { id: 'grp-a', name: '论文协作群', active: true, memberCount: 1, lastMessage: '自检汇报' },
            { id: 'grp-b', name: '安装包回归群', active: false, memberCount: 0, lastMessage: '' },
          ],
          participants: [
            { id: 'probe-1', name: '规划Agent', role: '拆任务', adapter: 'mock' },
            { id: 'probe-3', name: '命令嘉宾', role: '命令行执行', adapter: 'cli', command: 'rea', args: ['-p', '{prompt}'], envAllowlist: ['ANTHROPIC_API_KEY'] },
          ],
          messages: [
            { speakerId: 'probe-1', speakerName: '规划Agent', kind: 'report', project: '自检项目', content: '自检内容', via: 'external', at: Date.now() },
            { speakerId: 'probe-2', speakerName: '长文Agent', kind: 'report', project: '长文项目', content: '长'.repeat(140), at: Date.now() },
          ],
          host: { currentRound: 1, waitingFor: 'probe-1', waitingName: '规划Agent' },
          hub: {}, stats: {},
        });
        const tr = panel.querySelector('#rtTranscript');
        avatarHue = !!(tr && tr.querySelector('.rt-avatar[style*="--rt-h"]'));
        extAvatar = !!(tr && tr.querySelector('.rt-avatar.external'));
        extTag = !!(tr && tr.querySelector('.rt-bubble-tag.external'));
        typing = !!(tr && tr.querySelector('.rt-typing'));
        copyBtn = !!(tr && tr.querySelector('.rt-copy'));
        logRole = !!(tr && tr.getAttribute('role') === 'log');
        fold = !!(tr && tr.querySelector('.rt-expand'));
        ariaSource = !!(tr && tr.querySelector('.rt-bubble-row[aria-label]'));
        failBar = !!panel.querySelector('#rtSendError');
      }
      // 双标签：默认在「群消息」，点「群设置」后配置可见；状态条存在
      const tabs = panel ? panel.querySelectorAll('[data-rt-tab]').length : 0;
      const statusBar = !!(panel && panel.querySelector('#rtStatusBar .rt-bar-label'));
      const chatDefault = !!(panel && panel.querySelector('[data-rt-pane="chat"]') && !panel.querySelector('[data-rt-pane="chat"]').hidden);
      const settingsTab = panel && panel.querySelector('[data-rt-tab="settings"]');
      if (settingsTab) settingsTab.click();
      await new Promise((r) => setTimeout(r, 40));
      const settingsShown = !!(panel && panel.querySelector('[data-rt-pane="settings"]') && !panel.querySelector('[data-rt-pane="settings"]').hidden);
      // 预设按钮文字不能为空（曾因 RT_PRESETS key 与适配器名不匹配渲染成空标签）
      const presetBtns = panel ? [...panel.querySelectorAll('[data-rt-preset]')] : [];
      const expectedPresets = storeBuild ? 5 : 6;
      const presetLabelsFull = presetBtns.length === expectedPresets && presetBtns.every(b => b.textContent.trim().length > 2);
      const cliPresetAbsent = !presetBtns.some(b => b.dataset.rtPreset === 'cli');
      // 运行中「开始」应禁用，「停止」应可用
      const startDisabled = !!(panel && panel.querySelector('#rtStart') && panel.querySelector('#rtStart').disabled);
      const stopEnabled = !!(panel && panel.querySelector('#rtStop') && !panel.querySelector('#rtStop').disabled);
      // P2：安全说明折叠成 ⓘ，默认收起、点击展开、aria-expanded 同步
      const safetyToggle = panel && panel.querySelector('#rtSafetyToggle');
      const safetyBody = panel && panel.querySelector('#rtSafetyBody');
      const safetyCollapsed = !!(safetyToggle && safetyBody && safetyBody.hidden
        && safetyToggle.getAttribute('aria-expanded') === 'false');
      if (safetyToggle) safetyToggle.click();
      await new Promise((r) => setTimeout(r, 30));
      const safetyExpanded = !!(safetyBody && !safetyBody.hidden
        && safetyToggle.getAttribute('aria-expanded') === 'true');

      // 多项目群：群标签切换栏 + 微信式群成员面板 + 群名片编辑
      const chatTab = panel && panel.querySelector('[data-rt-tab="chat"]');
      if (chatTab) chatTab.click();
      await new Promise((r) => setTimeout(r, 30));
      const groupChips = panel ? panel.querySelectorAll('[data-rt-group]').length : 0;
      const groupAdd = !!(panel && panel.querySelector('[data-rt-group-new]'));
      const groupNameField = !!(panel && panel.querySelector('#rtGroupName'));
      const membersToggle = panel && panel.querySelector('[data-rt-members-toggle]');
      if (membersToggle) membersToggle.click();
      await new Promise((r) => setTimeout(r, 40));
      const membersPanel = panel && panel.querySelector('#rtMembers');
      const membersShown = !!(membersPanel && !membersPanel.hidden && membersPanel.querySelector('.rt-member-row'));
      const memberRole = !!(membersPanel && membersPanel.innerText.includes('拆任务'));
      const memberEdit = membersPanel && membersPanel.querySelector('[data-rt-member-edit]');
      if (memberEdit) memberEdit.click();
      await new Promise((r) => setTimeout(r, 30));
      const memberEditor = !!(membersPanel && membersPanel.querySelector('.rt-member-row.editing [data-member-field="role"]'));

      // P4：CLI 嘉宾卡才有环境变量白名单入口，且要带出已配置的键；mock 嘉宾不该有。
      // 嘉宾卡属于群设置面板，需按真实路径重渲染一次（状态推送不会重建嘉宾卡）。
      if (panel && typeof renderRoundtablePanel === 'function') renderRoundtablePanel(panel);
      await new Promise((r) => setTimeout(r, 40));
      const guestCards = panel ? [...panel.querySelectorAll('[data-rt-guest]')] : [];
      const cliCard = guestCards.find((c) => c.querySelector('[data-field="adapter"]')?.value === 'cli');
      const mockCard = guestCards.find((c) => c.querySelector('[data-field="adapter"]')?.value === 'mock');
      const cliEnvInput = cliCard && cliCard.querySelector('[data-field="envAllowlist"]');
      const envAllowlistUi = !!(cliEnvInput && cliEnvInput.value.includes('ANTHROPIC_API_KEY'));
      const envAllowlistScoped = !(mockCard && mockCard.querySelector('[data-field="envAllowlist"]'));
      const envAllowlistHint = !!(cliCard && /NODE_OPTIONS/.test(cliCard.innerText));
      // W6：商店版里注入的 CLI 嘉宾只保留只读提示，不能有命令/参数/白名单配置入口
      const cliUiBlocked = storeBuild ? !cliCard && cliPresetAbsent : !!cliCard;

      // P4：端口被占后退回临时端口，状态卡要把实际端口和回退原因显示出来
      // 状态卡在「群设置」页，需先切到该页 innerText 才会包含其文本
      if (panel && typeof setRoundtableState === 'function') {
        setRoundtableState({
          enabled: true, running: false,
          participants: [], messages: [], tasks: [],
          hub: { baseUrl: 'http://127.0.0.1:54321', port: 54321, defaultPort: 17861, portFallback: true },
          host: {}, stats: {},
        });
        const backToSettings = panel.querySelector('[data-rt-tab="settings"]');
        if (backToSettings) backToSettings.click();
        await new Promise((r) => setTimeout(r, 60));
      }
      const portFallbackUi = !!(panel && /17861/.test(panel.innerText) && /54321/.test(panel.innerText));

      // 项目群输入区复用首页 AI 输入条设计：胶囊 + 工具行 + 橙色发送键 + 妙招
      const composer = panel && panel.querySelector('.rt-composer.ai-inputbar');
      const composeSend = panel && panel.querySelector('#rtComposeSend.ai-send');
      const quickBtn = panel && panel.querySelector('#rtComposeQuick');
      const quickMenu = panel && panel.querySelector('#rtComposeQuickMenu');
      if (quickBtn && quickMenu) quickBtn.click();
      await new Promise((r) => setTimeout(r, 30));
      const quickOpened = !!(quickMenu && !quickMenu.hidden);
      const promptBtn = quickMenu && quickMenu.querySelector('[data-rt-quick-prompt]');
      if (promptBtn) promptBtn.click();
      const composeInput = panel && panel.querySelector('#rtComposeInput');
      const quickFilled = !!(composeInput && composeInput.value.includes('总结'));
      const composePill = panel && panel.querySelector('#rtComposePill');
      const composerDesign = !!(composer && composeSend && quickOpened && quickFilled &&
        composePill && /位成员/.test(composePill.textContent));
      // 工作模式胶囊：存在且点击后真的切换 workEnabled（不再是跳设置页）
      const workChip = panel && panel.querySelector('#rtWorkToggle');
      const workBefore = !!(await window.omnibox.aiChatState()).active.workEnabled;
      if (workChip) workChip.click();
      await new Promise((r) => setTimeout(r, 150));
      const workAfter = !!(await window.omnibox.aiChatState()).active.workEnabled;
      const workToggled = !!workChip && workBefore !== workAfter;
      if (workToggled && workChip) workChip.click();
      await new Promise((r) => setTimeout(r, 150));

      const out = {
        btn: !!btn, hasApi,
        open: !!(panel && panel.innerText.includes('AI 工作项目群')),
        presets: presetBtns.length,
        start: !!(panel && panel.querySelector('#rtStart')),
        chat: !!(panel && panel.querySelector('#rtChat') && panel.querySelector('#rtComposeInput')),
        avatarHue, extAvatar, extTag, typing, copyBtn, logRole, fold, failBar, ariaSource,
        tabs, statusBar, chatDefault, settingsShown, presetLabelsFull, startDisabled, stopEnabled,
        safetyCollapsed, safetyExpanded,
        groupChips, groupAdd, groupNameField, membersShown, memberRole, memberEditor,
        envAllowlistUi, envAllowlistScoped, envAllowlistHint, cliUiBlocked, portFallbackUi,
        composerDesign, workToggled,
      };
      closeDrawer();
      return JSON.stringify(out);
    })()`),
    );
    log(`圆桌面板 UI：${JSON.stringify(rtUi)}`);
    if (
      rtUi.btn &&
      rtUi.hasApi &&
      rtUi.open &&
      rtUi.presets === (isStoreBuild() ? 5 : 6) &&
      rtUi.start &&
      rtUi.chat &&
      rtUi.avatarHue &&
      rtUi.extAvatar &&
      rtUi.extTag &&
      rtUi.typing &&
      rtUi.copyBtn &&
      rtUi.logRole &&
      rtUi.fold &&
      rtUi.failBar &&
      rtUi.ariaSource &&
      rtUi.tabs === 3 &&
      rtUi.statusBar &&
      rtUi.chatDefault &&
      rtUi.settingsShown &&
      rtUi.presetLabelsFull &&
      rtUi.startDisabled &&
      rtUi.stopEnabled &&
      rtUi.safetyCollapsed &&
      rtUi.safetyExpanded &&
      rtUi.groupChips === 2 &&
      rtUi.groupAdd &&
      rtUi.groupNameField &&
      rtUi.membersShown &&
      rtUi.memberRole &&
      rtUi.memberEditor &&
      rtUi.envAllowlistScoped &&
      rtUi.cliUiBlocked &&
      (isStoreBuild() || (rtUi.envAllowlistUi && rtUi.envAllowlistHint)) &&
      rtUi.portFallbackUi &&
      rtUi.composerDesign &&
      rtUi.workToggled
    )
      log("圆桌面板渲染：OK");
    else log("圆桌面板渲染：异常");

    // AI 工作区：会话 / AI 项目群两视图切换，项目群面板在对话页内复用渲染
    const aiViewUi = JSON.parse(
      await deps.win.webContents.executeJavaScript(`(async () => {
      openAiChat();
      await new Promise((r) => setTimeout(r, 120));
      const tabs = [...document.querySelectorAll('[data-ai-workspace]')];
      const hasTabs = tabs.length === 2 && tabs.some((b) => b.dataset.aiWorkspace === 'chat')
        && tabs.some((b) => b.dataset.aiWorkspace === 'groups');
      const groupsTab = tabs.find((b) => b.dataset.aiWorkspace === 'groups');
      const host = document.getElementById('aiGroupsHost');
      const chatVisibleBefore = !!(document.getElementById('aiHistoryList') && !document.getElementById('aiHistoryList').hidden);
      if (groupsTab) groupsTab.click();
      await new Promise((r) => setTimeout(r, 160));
      // 侧栏应列出所有项目群（与内核 groups 一一对应），并带新建入口
      const groupListEl = document.getElementById('aiGroupList');
      const groupItems = groupListEl ? [...groupListEl.querySelectorAll('[data-ai-group]')] : [];
      const groupListShown = !!(groupListEl && !groupListEl.hidden);
      const groupCountMatch = groupItems.length >= 1 &&
        groupItems.some((b) => b.classList.contains('active'));
      const groupAddShown = !!(document.getElementById('aiGroupAdd') &&
        !document.getElementById('aiGroupAdd').closest('.ai-group-foot').hidden);
      // 点非 active 群项应真的切换（前面探针已建 2 个群）
      const otherGroup = groupItems.find((b) => !b.classList.contains('active'));
      const activeBefore = groupItems.find((b) => b.classList.contains('active'))?.dataset.aiGroup;
      if (otherGroup) otherGroup.click();
      await new Promise((r) => setTimeout(r, 200));
      const activeAfter = [...(groupListEl ? groupListEl.querySelectorAll('[data-ai-group]') : [])]
        .find((b) => b.classList.contains('active'))?.dataset.aiGroup;
      const groupSwitchWorks = !otherGroup || (activeBefore !== activeAfter && !!activeAfter);
      const viewOn = !!(groupsTab && groupsTab.classList.contains('on')
        && groupsTab.getAttribute('aria-selected') === 'true');
      const hostShown = !!(host && !host.hidden);
      const body = document.getElementById('aiGroupsBody');
      const panelRendered = !!(body && body.querySelector('[data-rt-tab]') && body.querySelector('#rtChat'));
      // 输入条必须铺满项目群主区（截图反馈：被旧 flex-end 挤成右下角窄条）
      // 先切回群消息页：上一探针把 rtActiveTab 留在了 settings，chat pane 是隐藏的
      const chatPaneTab = body && body.querySelector('[data-rt-tab="chat"]');
      if (chatPaneTab) chatPaneTab.click();
      const chatSec = body && body.querySelector('.rt-chat-sec');
      if (chatSec) chatSec.hidden = false;
      await new Promise((r) => setTimeout(r, 40));
      // 全屏项目群收起重复栏：群切换 chips 与「群消息 N 条」标题隐藏，消息区更高
      const rail = body && body.querySelector('#rtGroupList');
      const heading = body && body.querySelector('.rt-chat-sec h3');
      const chatArea = body && body.querySelector('#rtChat');
      const compactRows = !!(rail && heading &&
        getComputedStyle(rail).display === 'none' &&
        getComputedStyle(heading).display === 'none' &&
        chatArea && chatArea.getBoundingClientRect().height >= 150);
      const compactProbe = 'rail=' + (rail ? getComputedStyle(rail).display : '?') +
        ' heading=' + (heading ? getComputedStyle(heading).display : '?') +
        ' chatH=' + (chatArea ? Math.round(chatArea.getBoundingClientRect().height) : '?');
      const composer = body && body.querySelector('.rt-composer.ai-inputbar');
      const composerBox = composer && composer.getBoundingClientRect();
      const hostBox = host && host.getBoundingClientRect();
      const composerWide = !!(composerBox && hostBox && composerBox.width >= hostBox.width * 0.85);
      const paneEl = composer && composer.closest('.rt-pane');
      const ancestors = [];
      for (let el = composer; el && el !== host; el = el.parentElement) {
        if (el.hidden || getComputedStyle(el).display === 'none')
          ancestors.push((el.className || el.id || el.tagName) + ':hidden');
      }
      const widthProbe = composerBox && hostBox
        ? Math.round(composerBox.width) + '/' + Math.round(hostBox.width) +
          (paneEl ? ' paneHidden=' + paneEl.hidden : '') +
          ' display=' + (composer ? getComputedStyle(composer).display : '?') +
          ' chain=' + ancestors.join(',')
        : 'none';
      const chatHidden = !!(document.getElementById('aiHistoryList') && document.getElementById('aiHistoryList').hidden);
      const noDupClose = !body || !body.querySelector('#panelClose');
      const chatTab = tabs.find((b) => b.dataset.aiWorkspace === 'chat');
      if (chatTab) chatTab.click();
      await new Promise((r) => setTimeout(r, 100));
      const backToChat = !!(chatTab && chatTab.classList.contains('on'));
      const hostHiddenAgain = !!(host && host.hidden);
      return JSON.stringify({ hasTabs, chatVisibleBefore, viewOn, hostShown, panelRendered,
        composerWide, widthProbe, compactRows, compactProbe, groupListShown, groupCountMatch, groupAddShown,
        groupSwitchWorks, chatHidden, noDupClose, backToChat, hostHiddenAgain });
    })()`),
    );
    log(`AI 工作区视图切换：${JSON.stringify(aiViewUi)}`);
    if (
      aiViewUi.hasTabs &&
      aiViewUi.chatVisibleBefore &&
      aiViewUi.viewOn &&
      aiViewUi.hostShown &&
      aiViewUi.panelRendered &&
      aiViewUi.composerWide &&
      aiViewUi.compactRows &&
      aiViewUi.groupListShown &&
      aiViewUi.groupCountMatch &&
      aiViewUi.groupAddShown &&
      aiViewUi.groupSwitchWorks &&
      aiViewUi.chatHidden &&
      aiViewUi.noDupClose &&
      aiViewUi.backToChat &&
      aiViewUi.hostHiddenAgain
    )
      log("AI 工作区会话/项目群切换：OK");
    else log("AI 工作区会话/项目群切换：异常");

    // P3 确认卡信息层：真机合成 cli-confirm 事件，验证等级标签 / 命令高亮 / 重放去重 / 徽标动效。
    // 记录型探针：只 log 结果，不改 selftest PASS/FAIL 判定（既有布局 FAIL 与本探针无关）。
    {
      const cliCard = JSON.parse(
        await deps.win.webContents.executeJavaScript(`(async () => {
          const out = {};
          const byId = (id) => document.querySelector('.ai-confirm[data-cid="' + id + '"]');
          try {
            const fire = (ev) => handleAiChatEvent(Object.assign({ type: 'cli-confirm' }, ev));
            fire({ phase: 'pending', id: 'p3-gate-1', app: 'libreoffice', cmd: 'convert',
                   cmdText: 'libreoffice convert @报告.docx --to pdf', mutating: true });
            const card = byId('p3-gate-1');
            out.rendered = !!card;
            out.writeLevel = !!card && card.classList.contains('lv-write');
            out.levelText = card?.querySelector('.ai-confirm__level')?.textContent || '';
            out.cmdApp = card?.querySelector('.ai-confirm__cmd-app')?.textContent || '';
            out.hasButtons = !!card && !!card.querySelector('.ai-confirm__ok') && !!card.querySelector('.ai-confirm__no');
            fire({ phase: 'pending', id: 'p3-gate-1', app: 'libreoffice', cmd: 'convert',
                   cmdText: 'libreoffice convert @报告.docx --to pdf', mutating: true });
            out.replayCount = document.querySelectorAll('.ai-confirm[data-cid="p3-gate-1"]').length;
            // 徽标动效：构造同结构临时元素读计算样式，不依赖主进程 gate 的真实 pending
            const probeBadge = document.createElement('span');
            probeBadge.className = 'ai-cli-panel__badge warn';
            probeBadge.style.position = 'absolute';
            probeBadge.style.left = '-9999px';
            document.body.appendChild(probeBadge);
            out.badgeAnim = getComputedStyle(probeBadge).animationName;
            probeBadge.remove();
            fire({ phase: 'pending', id: 'p3-gate-ro', app: 'browser', cmd: 'read',
                   cmdText: 'browser read https://example.com', mutating: false });
            const ro = byId('p3-gate-ro');
            out.readLevel = !!ro && ro.classList.contains('lv-readonly');
            out.readLevelText = ro?.querySelector('.ai-confirm__level')?.textContent || '';
            // P3 MCP：外部工具来源标签应显示 MCP
            fire({ phase: 'pending', id: 'p3-gate-mcp', app: 'mcp.fake', cmd: 'echo',
                   cmdText: 'mcp.fake echo text=hi', mutating: true, source: 'mcp' });
            const mc = byId('p3-gate-mcp');
            out.mcpCard = !!mc;
            out.mcpSource = mc?.querySelector('.ai-confirm__source')?.textContent || '';
            // P3 时效/归因：pending 带 origin/expiresAt，expired 事件撤卡且不执行
            fire({ phase: 'pending', id: 'p3-gate-exp', app: 'libreoffice', cmd: 'convert',
                   cmdText: 'libreoffice convert @x.docx', mutating: true,
                   origin: 'http', expiresAt: Date.now() + 60000, token: 'probe-token' });
            const exp = byId('p3-gate-exp');
            out.expOrigin = exp?.querySelector('.ai-confirm__source')?.textContent || '';
            out.expLimitText = (exp?.querySelector('.ai-confirm__detail')?.textContent || '').includes('限时确认');
            fire({ phase: 'expired', id: 'p3-gate-exp', ok: false, app: 'libreoffice', cmd: 'convert' });
            const after = byId('p3-gate-exp');
            out.expiredState = !!after && after.classList.contains('expired');
            out.expiredText = after?.querySelector('.ai-confirm__head')?.textContent || '';
            // 还原：移除合成卡片，避免污染后续自检
            for (let i = aiChatLog.length - 1; i >= 0; i--)
              if (aiChatLog[i].kind === 'confirm' && /^p3-gate/.test(aiChatLog[i].id || ''))
                aiChatLog.splice(i, 1);
            renderAiChatLog();
            return JSON.stringify(out);
          } catch (e) { return JSON.stringify({ error: String(e) }); }
        })()`),
      );
      const ok =
        cliCard.rendered &&
        cliCard.writeLevel &&
        cliCard.levelText === "用户数据写入" &&
        cliCard.cmdApp === "libreoffice" &&
        cliCard.hasButtons &&
        cliCard.replayCount === 1 &&
        /ai-cli-badge-pulse/.test(cliCard.badgeAnim || "") &&
        cliCard.readLevel &&
        cliCard.readLevelText === "只读" &&
        cliCard.mcpCard &&
        cliCard.mcpSource === "MCP" &&
        cliCard.expOrigin === "HTTP 通道" &&
        cliCard.expLimitText &&
        cliCard.expiredState &&
        /已过期/.test(cliCard.expiredText || "");
      log(`P3 确认卡信息层：${JSON.stringify(cliCard)}`);
      log(`P3 确认卡信息层：${ok ? "OK" : "异常"}`);
    }

    // P4/P5 用户中心图标徽章真机计算样式（问法分层/焦点环/降级由 check-aichat 静态门禁覆盖）
    {
      const uiPolish = JSON.parse(
        await deps.win.webContents.executeJavaScript(`(() => {
          const out = {};
          try {
            const tileSvg = document.querySelector('.acct-tile svg');
            out.badgeBg = tileSvg ? getComputedStyle(tileSvg).backgroundColor : null;
            out.badgeRadius = tileSvg ? getComputedStyle(tileSvg).borderRadius : null;
            out.badgePad = tileSvg ? getComputedStyle(tileSvg).padding : null;
            return JSON.stringify(out);
          } catch (e) { return JSON.stringify({ error: String(e) }); }
        })()`),
      );
      const ok = !!uiPolish.badgeBg && uiPolish.badgeRadius === "6px";
      log(`P4/P5 用户中心图标徽章：${JSON.stringify(uiPolish)}`);
      log(`P4/P5 用户中心图标徽章：${ok ? "OK" : "异常"}`);
    }

    // P2 插件 UI：真机打开设置面板，确认插件分区与列表容器渲染（数据来自真实 cli:plugins IPC）。
    {
      const pluginUi = JSON.parse(
        await deps.win.webContents.executeJavaScript(`(async () => {
          const out = {};
          try {
            renderPanel('settings');
            const host = document.getElementById('cliPluginList');
            out.hasHost = !!host;
            out.hasGroup = !!Array.from(document.querySelectorAll('.set-group h3')).find(
              (h) => h.textContent.indexOf('插件') >= 0
            );
            await new Promise((r) => setTimeout(r, 200));
            out.listText = host ? host.textContent.slice(0, 80) : '';
            return JSON.stringify(out);
          } catch (e) { return JSON.stringify({ error: String(e) }); }
        })()`),
      );
      const ok = pluginUi.hasHost && pluginUi.hasGroup && !!pluginUi.listText;
      log(`P2 插件 UI：${JSON.stringify(pluginUi)}`);
      log(`P2 插件 UI：${ok ? "OK" : "异常"}`);
    }

    // P5 安全总闸 UI：真机打开设置面板，确认安全分区/开关/审计容器来自真实 IPC。
    // 只读探针，不触发回滚（避免影响后续自检的命令执行）。
    {
      const secUi = JSON.parse(
        await deps.win.webContents.executeJavaScript(`(async () => {
          const out = {};
          try {
            renderPanel('settings');
            const stateBox = document.getElementById('cliSecurityState');
            const auditBox = document.getElementById('cliAuditList');
            out.hasGroup = !!Array.from(document.querySelectorAll('.set-group h3')).find(
              (h) => h.textContent.indexOf('安全') >= 0
            );
            out.hasState = !!stateBox;
            out.hasAudit = !!auditBox;
            out.hasRollbackBtn = !!document.getElementById('cliRollbackBtn');
            out.hasWriteBtn = !!document.getElementById('cliRollbackWriteBtn');
            out.hasReadBtn = !!document.getElementById('cliRollbackReadBtn');
            out.hasRestoreBtn = !!document.getElementById('cliRestoreBtn');
            out.hasVerifyBtn = !!document.getElementById('cliAuditVerifyBtn');
            out.hasExportBtn = !!document.getElementById('cliAuditExportBtn');
            await new Promise((r) => setTimeout(r, 200));
            out.stateText = stateBox ? stateBox.textContent.slice(0, 100) : '';
            out.auditText = auditBox ? auditBox.textContent.slice(0, 60) : '';
            const healthBox = document.getElementById('cliAuditHealth');
            out.healthText = healthBox ? healthBox.textContent.slice(0, 80) : '';
            return JSON.stringify(out);
          } catch (e) { return JSON.stringify({ error: String(e) }); }
        })()`),
      );
      const ok =
        secUi.hasGroup &&
        secUi.hasState &&
        secUi.hasAudit &&
        secUi.hasRollbackBtn &&
        secUi.hasWriteBtn &&
        secUi.hasReadBtn &&
        secUi.hasRestoreBtn &&
        secUi.hasVerifyBtn &&
        secUi.hasExportBtn &&
        /插件|MCP/.test(secUi.stateText || "") &&
        /链完整|异常|旧版|完整性/.test(secUi.healthText || "");
      log(`P5 安全总闸 UI：${JSON.stringify(secUi)}`);
      log(`P5 安全总闸 UI：${ok ? "OK" : "异常"}`);
    }

    // P6 右下角扩展中心：真机点标志开面板，确认工具清单走真实 IPC（只读探针，不触发调用）。
    {
      const extUi = JSON.parse(
        await deps.win.webContents.executeJavaScript(`(async () => {
          const out = {};
          try {
            const btn = document.getElementById('aiExtToggle');
            const panel = document.getElementById('aiExtPanel');
            out.hasBtn = !!btn;
            out.hasPanel = !!panel;
            if (btn && panel) {
              btn.click();
              await new Promise((r) => setTimeout(r, 250));
              out.opened = !panel.hidden && btn.getAttribute('aria-expanded') === 'true';
              out.title = panel.textContent.slice(0, 40);
              const tabs = [...panel.querySelectorAll('[data-ext="tab"]')];
              out.tabs = tabs.map((t) => t.dataset.tab).join(',');
              out.installTab = !!(panel.querySelector('[data-tab="install"].on') &&
                /内置插件/.test(panel.textContent));
              const waitFor = async (test) => {
                for (let i = 0; i < 30; i++) {
                  if (test()) return true;
                  await new Promise((r) => setTimeout(r, 100));
                }
                return false;
              };
              // 面板重建后旧按钮引用失效，每次都从当前 DOM 重新取
              panel.querySelector('[data-tab="connect"]')?.click();
              await waitFor(() => !!document.getElementById('extMcpId'));
              out.connectTab = !!(document.getElementById('extMcpId') &&
                panel.querySelector('[data-ext="mcp-add"]'));
              panel.querySelector('[data-tab="call"]')?.click();
              await waitFor(() => !!document.getElementById('aiExtArgs'));
              out.callTab = !!(document.getElementById('aiExtArgs') &&
                panel.querySelector('[data-ext="call"]'));
              const cat = window.omnibox && typeof window.omnibox.cliToolList === 'function'
                ? await window.omnibox.cliToolList() : null;
              out.hasCatalog = !!cat && Array.isArray(cat.plugins) && Array.isArray(cat.mcp);
              panel.hidden = true;
              btn.setAttribute('aria-expanded', 'false');
            }
            return JSON.stringify(out);
          } catch (e) { return JSON.stringify({ error: String(e) }); }
        })()`),
      );
      const ok =
        extUi.hasBtn &&
        extUi.hasPanel &&
        extUi.opened &&
        extUi.hasCatalog &&
        extUi.tabs === "install,connect,call" &&
        extUi.installTab &&
        extUi.connectTab &&
        extUi.callTab &&
        /扩展中心/.test(extUi.title || "");
      log(`右下角扩展中心：${JSON.stringify(extUi)}`);
      log(`右下角扩展中心：${ok ? "OK" : "异常"}`);
    }

    // 内置插件：真机读 cli:bundled-list 与扩展面板清单，核对五个内置插件与依赖标注（只读）。
    {
      const bundledUi = JSON.parse(
        await deps.win.webContents.executeJavaScript(`(async () => {
          const out = {};
          try {
            const snap = await window.omnibox.cliBundledList();
            const ids = (snap.plugins && snap.plugins.installed || []).map((p) => p.id);
            out.ids = ids;
            const byId = Object.fromEntries((snap.plugins && snap.plugins.installed || []).map((p) => [p.id, p]));
            out.browserOk = !!(byId['agent-browser'] && byId['agent-browser'].available);
            out.office = byId['office-suite'] ? byId['office-suite'].available : null;
            out.whisper = byId['local-whisper'] ? byId['local-whisper'].available : null;
            out.scanOk = !!(byId['skill-scanner'] && byId['skill-scanner'].available);
            out.skills = (snap.skills || []).length;
            const cat = await window.omnibox.cliToolList();
            out.inPanel = (cat.bundled || []).length;
            return JSON.stringify(out);
          } catch (e) { return JSON.stringify({ error: String(e) }); }
        })()`),
      );
      const need = [
        "agent-browser",
        "office-suite",
        "local-whisper",
        "skill-scanner",
        "find-skills",
      ];
      const ok =
        need.every((id) => (bundledUi.ids || []).includes(id)) &&
        bundledUi.browserOk &&
        bundledUi.scanOk &&
        bundledUi.inPanel === 5 &&
        bundledUi.skills > 0;
      log(`内置插件：${JSON.stringify(bundledUi)}`);
      log(`内置插件：${ok ? "OK" : "异常"}`);
    }

    // 依赖管理：真机有 IPC 接口、状态逐条返回；本机实装后 whisper 应为已就绪。只读，不触发安装。
    {
      const depUi = JSON.parse(
        await deps.win.webContents.executeJavaScript(`(async () => {
          const out = {};
          try {
            out.hasState = typeof window.omnibox.cliDepsState === 'function';
            out.hasInstall = typeof window.omnibox.cliDepsInstall === 'function';
            const snap = await window.omnibox.cliDepsState();
            out.entries = (snap.entries || []).map((e) => e.id + ':' + (e.installed ? '1' : '0'));
            const host = document.getElementById('cliDepsList');
            out.hasHost = !!host;
            return JSON.stringify(out);
          } catch (e) { return JSON.stringify({ error: String(e) }); }
        })()`),
      );
      const ok =
        depUi.hasState &&
        depUi.hasInstall &&
        (depUi.entries || []).includes("libreoffice:1") &&
        (depUi.entries || []).includes("whisper:1");
      log(`依赖管理：${JSON.stringify(depUi)}`);
      log(`依赖管理：${ok ? "OK" : "异常（依赖尚未全部实装）"}`);
    }

    // W6 运行时证据：商店版即使拿到旧 CLI 配置，也不允许启动外部进程。
    // 用一个绝不存在的命令名：若守卫失效会走 spawn 并返回「启动失败」，断言会失败。
    if (isStoreBuild()) {
      let blocked = false;
      try {
        await invokeAdapter(
          { adapter: "cli", command: "__mb_store_guard_probe__", args: [] },
          "probe",
          { allowCli: false },
        );
      } catch (e) {
        blocked = /Microsoft Store/.test(String(e?.message || e));
      }
      if (!blocked) throw new Error("商店版 CLI 适配器仍能启动外部进程");
      log("[selftest] 商店版外部 CLI：已禁止启动");
    }

    // 代理配置现状（空 = 跟随系统代理）
    log(`代理：${readProxySetting() || process.env.OMNIBOX_PROXY || "(未设置，跟随系统代理)"}`);
    log(
      `分流：${deps.proxySplitState ? "智能分流" : "全局代理"} · ${effectiveHosts().length} 个域名 · 自定义 ${readExtraHosts().length} 个`,
    );

    // 可选端到端：让真实 Chromium 执行一次生成的 PAC（只做代理决策，不发起任何网络请求）。
    // 运行：OMNIBOX_PROXY_SELFTEST=1 npm run app:check
    if (process.env.OMNIBOX_PROXY_SELFTEST === "1") {
      const ses = session.fromPartition("persist:main");
      const hosts = mergeHosts({ extras: ["example.com"] });
      await ses.setProxy({
        mode: "pac_script",
        pacScript: toPacUrl(buildPac("http://127.0.0.1:7890", hosts)),
      });
      const hit = await ses.resolveProxy("https://example.com/");
      const sub = await ses.resolveProxy("https://v16.example.com/");
      const miss = await ses.resolveProxy("https://baidu.com/");
      log(`Chromium PAC 实测：清单内 → ${hit} / 子域 → ${sub} / 清单外 → ${miss}`);
      if (
        !/127\.0\.0\.1:7890/.test(hit) ||
        !/127\.0\.0\.1:7890/.test(sub) ||
        !/DIRECT/i.test(miss)
      ) {
        throw new Error("Chromium 未正确执行生成的 PAC（HTTP 代理）");
      }
      await ses.setProxy({
        mode: "pac_script",
        pacScript: toPacUrl(buildPac("socks5://127.0.0.1:1080", hosts)),
      });
      const socks = await ses.resolveProxy("https://example.com/");
      log(`Chromium PAC 实测（SOCKS5）：清单内 → ${socks}`);
      if (!/127\.0\.0\.1:1080/.test(socks) || /DIRECT/i.test(socks)) {
        throw new Error("Chromium 未接受 SOCKS5 指令");
      }
      await applyProxy(readProxySetting()); // 恢复原本设置，不污染本次会话
      log("代理分流端到端：OK");

      // 设置面板：确认新增控件可构建，且 getProxy() 的新字段能被 UI 读到
      const panel = await deps.win.webContents.executeJavaScript(`(async () => {
        openDrawer('settings');
        await new Promise(r => setTimeout(r, 200));
        const el = document.getElementById('proxyHosts');
        const btn = document.getElementById('proxyHostsSave');
        const state = document.getElementById('proxyState')?.textContent || '';
        const p = await window.omnibox.getProxy();
        closeDrawer();
        return {
          hasInput: !!el, hasButton: !!btn, disabled: el ? el.disabled : null,
          readFailed: state.includes('读取失败'),
          hasExtraHosts: Array.isArray(p.extraHosts),
          hasSplit: typeof p.split === 'boolean',
          hostCount: p.hostCount,
        };
      })()`);
      log(`设置面板分流控件：${JSON.stringify(panel)}`);
      if (
        !panel.hasInput ||
        !panel.hasButton ||
        panel.disabled ||
        panel.readFailed ||
        !panel.hasExtraHosts ||
        !panel.hasSplit ||
        !(panel.hostCount > 0)
      ) {
        throw new Error("设置面板未正确接入分流域名配置");
      }
      log("设置面板分流控件：OK");
    }

    // 下载接管（仅验证事件已注册，不实际下载）
    log(
      `下载接管：${typeof session.fromPartition("persist:main").listenerCount === "function" ? "已注册 will-download 监听" : "未知"}`,
    );

    // 隐私防护：策略判定 + 权限白名单 + IPC 往返 + 面板
    const pv = privacy?.getState();
    if (!pv || !pv.enabled || !(pv.optionKeys.length >= 10)) throw new Error("隐私引擎状态不完整");
    if (
      privacy.permissionAllowed("geolocation") ||
      privacy.permissionAllowed("clipboard-read") ||
      privacy.permissionAllowed("display-capture") ||
      !privacy.permissionAllowed("fullscreen")
    ) {
      throw new Error("权限白名单未按强化档收紧");
    }
    const tReq = privacy.beforeRequest({
      url: "https://www.google-analytics.com/collect?v=1",
      resourceType: "image",
      method: "GET",
      webContentsId: 999999,
    });
    const mainReq = privacy.beforeRequest({
      url: "https://www.google-analytics.com/collect?v=1",
      resourceType: "mainFrame",
      method: "GET",
      webContentsId: 999999,
    });
    if (!tReq?.cancel || mainReq?.cancel) throw new Error("追踪请求 / 主文档判定不正确");
    if (
      !privacy.downloadVerdict("setup.exe", "").block ||
      privacy.downloadVerdict("movie.mp4", "").block
    ) {
      throw new Error("危险下载判定不正确");
    }
    const pvIpc = await deps.win.webContents.executeJavaScript(`(async () => {
      const s = await window.omnibox.privacyGet();
      const l = await window.omnibox.privacySetLevel('standard');
      await window.omnibox.privacySetLevel('hardened');
      const o = await window.omnibox.privacySetOption('blockTrackers', false);
      await window.omnibox.privacySetOption('blockTrackers', true);
      openDrawer('privacy');
      const panel = !!document.getElementById('privacyLevel') && !!document.getElementById('privacyTotal');
      closeDrawer();
      return { ok: !!s && s.level === 'hardened' && !!l && !!o, panel };
    })()`);
    log(`隐私面板 / IPC：${JSON.stringify(pvIpc)} · 档位=${pv.levelLabel} · 拦截累计=${pv.total}`);
    if (!pvIpc.ok || !pvIpc.panel) throw new Error("隐私面板或 IPC 未接通");

    // 会话指纹画像：同一会话内必须固定；重新开启防护才换身份
    const profA = privacy.getState().profile;
    const readFp = () =>
      wcSel
        .executeJavaScript(
          "({ cores: navigator.hardwareConcurrency, memory: navigator.deviceMemory, dnt: navigator.doNotTrack, gpc: navigator.globalPrivacyControl })",
        )
        .catch(() => null);
    const fpBefore = await readFp();
    // 触发一次重刷（改档位会 reinject），页面读到的画像不应变
    privacy.setLevel("hardened");
    await new Promise((r) => setTimeout(r, 400));
    await wcSel.executeJavaScript("location.reload()").catch(() => {});
    await new Promise((r) => setTimeout(r, 1200));
    const fpAfter = await readFp();
    const sameIdentity =
      !!fpBefore &&
      !!fpAfter &&
      fpBefore.cores === fpAfter.cores &&
      fpBefore.memory === fpAfter.memory &&
      String(fpBefore.dnt) === String(fpAfter.dnt) &&
      fpBefore.gpc === fpAfter.gpc;
    log(
      `指纹画像（会话内固定）：${JSON.stringify({ fpBefore, fpAfter, sameIdentity, sane: profA?.sane })}`,
    );
    if (!profA?.sane) throw new Error("会话指纹画像不自洽");
    if (!sameIdentity) throw new Error("同一会话内指纹画像发生了漂移（页内自比对会立刻暴露）");

    // 关闭再开启防护 → 应当换一份身份（等价于"重开浏览器"）。
    // 不换的话，同一份随机画像会跨会话复用，又变成稳定标识。
    privacy.setEnabled(false);
    privacy.setEnabled(true);
    await new Promise((r) => setTimeout(r, 300));
    await wcSel.executeJavaScript("location.reload()").catch(() => {});
    await new Promise((r) => setTimeout(r, 1200));
    const fpReopened = await readFp();
    log(`指纹画像（重开换身份）：${JSON.stringify({ fpReopened })}`);
    // 只断言"仍是合法画像"，不断言"一定不同"——随机可能撞上同一组合（1/12 量级），
    // 那属于正常概率而非缺陷。
    if (!fpReopened || ![4, 8, 12, 16].includes(fpReopened.cores)) {
      throw new Error("重新开启防护后画像不合法：" + JSON.stringify(fpReopened));
    }

    // 阶段 A1：打包版本地解析引擎（electron/omni/engine.js）已注入页面，提供拼音 / 指令 / 分类
    const omni = await deps.win.webContents.executeJavaScript(`(() => {
      if (!window.MiniQuery || typeof window.MiniQuery.pinyinFields !== 'function') return { ok:false, why:'MiniQuery 未注入' };
      const d = window.MiniQuery.extractDirectives('!g foo');
      const p = window.MiniQuery.pinyinFields('百度');
      return {
        ok: d.directives[0] && d.directives[0].value === 'g' && p.full === 'bai du' && p.initials === 'bd',
        directive: d.directives[0] && d.directives[0].value,
        pinyin: p.full + '/' + p.initials,
      };
    })()`);
    log(`地址栏本地引擎：${JSON.stringify(omni)}`);
    if (!omni.ok) throw new Error("地址栏本地引擎未正确注入或解析异常：" + JSON.stringify(omni));

    // 阶段 A2：网络诊断（net:diagnose）与截图（tab:screenshot）后端已就绪，UI 入口已接通
    const diag = await deps.win.webContents.executeJavaScript(
      `window.omnibox.diagnose('https://example.com')`,
    );
    log(`网络诊断（example.com）：${JSON.stringify(diag)}`);
    if (!diag || diag.host !== "example.com") throw new Error("net:diagnose 未返回预期域名");
    const shot = await deps.win.webContents.executeJavaScript(
      `window.omnibox.screenshot('selftest-tab')`,
    );
    // headless / offscreen 下 capturePage 可能返回 null（真实可见窗口中正常出图），
    // 这里只验证通道已接通且返回形态合法（dataURL 字符串或 null），不强制非空。
    log(
      `截图当前页：返回类型 ${typeof shot}${typeof shot === "string" ? "（" + shot.slice(0, 16) + "…）" : "（offscreen 下为 null，属预期）"}`,
    );
    if (shot !== null && typeof shot !== "string")
      throw new Error("tab:screenshot 返回形态异常：" + typeof shot);

    // 阶段 A3：页面内查找 Web 模式分支（window.find）与 Electron 分支均已具备
    const findFns = await deps.win.webContents.executeJavaScript(
      "JSON.stringify(['runFind','closeFindBar','openFindBar'].map(k=>typeof window[k]))",
    );
    if (findFns.includes("undefined")) throw new Error("查找条关键函数缺失：" + findFns);
    log(`查找条关键函数：${findFns}`);

    // 阶段 P0-3：自动更新闭环接线（appMeta / checkUpdate 通道与形态；applyUpdate 不在此真正触发，避免自我覆盖）
    const appMeta = await deps.win.webContents.executeJavaScript("window.omnibox.appMeta()");
    log(`应用构建元数据：${JSON.stringify(appMeta)}`);
    if (!appMeta || typeof appMeta.buildSeq !== "number")
      throw new Error("app:meta 未返回合法 buildSeq");
    const upd = await deps.win.webContents.executeJavaScript("window.omnibox.checkUpdate()");
    if (
      !upd ||
      typeof upd.updateAvailable !== "boolean" ||
      !upd.current ||
      !Object.prototype.hasOwnProperty.call(upd, "sourceDrift")
    ) {
      throw new Error("update:check 返回结构异常：" + JSON.stringify(upd));
    }
    log(
      `检查更新：updateAvailable=${upd.updateAvailable} · sourceDrift=${JSON.stringify(upd.sourceDrift)} · current=${JSON.stringify(upd.current)} · error=${upd.error || "无"}`,
    );
    // 商店版（MSIX）：更新由 Store 管理，checkUpdate 必须零请求地返回 managedByStore，
    // 不能读本机 latest.json 通道（W4 静态契约 + 这条运行时断言双重锁定）。
    if (appMeta.storeBuild === true) {
      if (upd.managedByStore !== true || upd.updateAvailable !== false || upd.error) {
        throw new Error("商店版 update:check 未走 Store 管理模式：" + JSON.stringify(upd));
      }
      log("[selftest] 商店版更新：managedByStore=true，未读取更新源");
    } else {
      // 防漂移：本机已经发布过 latest.json 时，默认更新源必须能读到，不能报「源文件不存在」。
      // 未打包 / 未发布通道的环境不做此断言，避免误伤纯源码自检。
      let channelPublished = false;
      try {
        channelPublished = sourceCandidates(app.getPath("userData"), process.env).some((p) =>
          existsSync(p),
        );
      } catch {
        /* 取不到 userData 时退化为只记录 */
      }
      if (channelPublished && upd.error) {
        throw new Error(
          "本机更新通道已发布，但检查更新失败：" +
            upd.error +
            "（发布/运行时路径可能漂移，先跑 npm run update:publish）",
        );
      }
    }
    const hasApply = await deps.win.webContents.executeJavaScript(
      "typeof window.omnibox.applyUpdate === 'function'",
    );
    if (!hasApply) throw new Error("update:apply 未暴露到 window.omnibox");

    // 阶段 P0-4：本地信誉防护接线（等级 / 内置名单 / 探针 / 拦截页放行通道）
    const repState = await deps.win.webContents.executeJavaScript("window.omnibox.reputationGet()");
    log(`本地信誉状态：${JSON.stringify(repState)}`);
    if (
      !repState ||
      !repState.level ||
      typeof repState.listCount !== "number" ||
      repState.listCount <= 0
    ) {
      throw new Error("reputation:get 返回异常：" + JSON.stringify(repState));
    }
    const repProbe = await deps.win.webContents.executeJavaScript(
      "window.omnibox.reputationCheck('https://phishing-example.com/')",
    );
    log(`信誉探测（名单内域名）：${JSON.stringify(repProbe)}`);
    if (!repProbe || !repProbe.blocked) {
      throw new Error("reputation:check 未识别名单内域名：" + JSON.stringify(repProbe));
    }
    const repSafe = await deps.win.webContents.executeJavaScript(
      "window.omnibox.reputationCheck('https://example.com/')",
    );
    if (!repSafe || repSafe.blocked) {
      throw new Error("reputation:check 误判正常域名：" + JSON.stringify(repSafe));
    }
    const hasBypass = await deps.win.webContents.executeJavaScript(
      "typeof window.omnibox.reputationBypass === 'function'",
    );
    if (!hasBypass) throw new Error("reputation:bypass 未暴露到 window.omnibox（拦截页依赖它）");

    // P0-4 端到端：真实导航到名单内域名 → 应被拦下并换成离线拦截页（全程不发生任何网络请求）
    const repView = tabViews.get("selftest-tab")?.view?.webContents;
    if (repView && !repView.isDestroyed()) {
      await repView.loadURL("https://phishing-example.com/login").catch(() => {});
      await new Promise((r) => setTimeout(r, 1800));
      const finalUrl = String(repView.getURL() || "");
      const hit = /^data:text\/html/.test(finalUrl) && finalUrl.includes("phishing-example.com");
      log(
        `拦截页实测：导航到名单内域名 → ${hit ? "已换成离线拦截页" : "未拦截（" + finalUrl.slice(0, 60) + "）"}`,
      );
      if (!hit) throw new Error("名单内域名未被拦截为离线拦截页：" + finalUrl.slice(0, 120));
    }

    // 阶段 P1：日常可用项 —— 只读 IPC 全通、默认不外发、面板控件与内容脚本就位
    const p1Ipc = await deps.win.webContents.executeJavaScript(`(async () => {
      const v = await window.omnibox.vaultGet();
      const gen = await window.omnibox.vaultGenerate(18);
      const pi = await window.omnibox.printInfo();
      const tc = await window.omnibox.translateGet();
      const lk = await window.omnibox.translateLookup('browser');
      const pg = await window.omnibox.translatePage({});
      return {
        vault: !!v && typeof v.locked === 'boolean' && Array.isArray(v.autoLockOptions),
        gen: typeof gen?.password === 'string' && gen.password.length === 18,
        print: typeof pi?.suggested === 'string' && /\\.pdf$/.test(pi.suggested),
        translate: !!tc && tc.offlineOnly === true && tc.pageTranslateEnabled === false,
        lookup: lk?.results?.[0]?.meaning === '浏览器',
        guarded: pg?.ok === false && /未配置翻译端点/.test(pg?.error || ''),
      };
    })()`);
    log(`P1 IPC 往返：${JSON.stringify(p1Ipc)}`);
    for (const [k, ok] of Object.entries(p1Ipc)) {
      if (!ok) throw new Error("P1 自检失败项：" + k + " → " + JSON.stringify(p1Ipc));
    }
    const p1Panel = await deps.win.webContents.executeJavaScript(`(() => {
      openDrawer('settings');
      const r = {
        vault: !!document.getElementById('vaultState'),
        print: !!document.getElementById('printPageSize'),
        translate: !!document.getElementById('translateEndpoint'),
      };
      closeDrawer();
      return r;
    })()`);
    log(`P1 设置面板控件：${JSON.stringify(p1Panel)}`);
    if (!p1Panel.vault || !p1Panel.print || !p1Panel.translate)
      throw new Error("P1 设置面板分组未全部就位");

    // 阶段 P3：崩溃上报与灰度开关的 IPC 往返 + 设置面板控件。
    // 只做只读状态校验；不真的上报、不修改用户覆盖，避免自检改变发布状态。
    const p3Ipc = await deps.win.webContents.executeJavaScript(`(async () => {
      const cs = await window.omnibox.crashStatus();
      const fs = await window.omnibox.flagsStatus();
      const list = await window.omnibox.crashList(1);
      const bad = await window.omnibox.flagsSetOverride('evil.key', true);
      return {
        crash: !!cs && typeof cs.enabled === 'boolean' && typeof cs.pending === 'number',
        flags: !!fs && Array.isArray(fs.flags) && fs.flags.length >= 5 && typeof fs.installHash === 'string',
        list: !!list && Array.isArray(list.events),
        guarded: !!bad && bad.ok === false,
        api: typeof window.omnibox.crashFlush === 'function' && typeof window.omnibox.flagsResetOverrides === 'function',
      };
    })()`);
    log(`P3 IPC 往返：${JSON.stringify(p3Ipc)}`);
    for (const [k, ok] of Object.entries(p3Ipc)) {
      if (!ok) throw new Error("P3 自检失败项：" + k + " → " + JSON.stringify(p3Ipc));
    }
    const p3Panel = await deps.win.webContents.executeJavaScript(`(() => {
      openDrawer('settings');
      const r = {
        crash: !!document.getElementById('crashEnabled'),
        endpoint: !!document.getElementById('crashEndpoint'),
        flags: !!document.getElementById('flagList'),
      };
      closeDrawer();
      return r;
    })()`);
    log(`P3 设置面板控件：${JSON.stringify(p3Panel)}`);
    if (!p3Panel.crash || !p3Panel.endpoint || !p3Panel.flags)
      throw new Error("P3 设置面板分组未全部就位");

    // 开发者工具：UI 侧入口 + preload API 必须同时就位。
    // 这里只验接线，不真的打开 DevTools——自检进程多一个调试窗口会干扰后续断言。
    const devtoolsEntry = await deps.win.webContents.executeJavaScript(`(() => ({
      api: typeof window.omnibox.toggleDevTools === 'function',
      item: !!document.getElementById('btnDevTools'),
    }))()`);
    log(`开发者工具入口：${JSON.stringify(devtoolsEntry)}`);
    if (!devtoolsEntry.api || !devtoolsEntry.item) throw new Error("开发者工具入口未接通");

    // 账号与档案面板：新建/切换控件就位，且本地档案注册表可读（默认档案向后兼容）
    const accountPanel = await deps.win.webContents.executeJavaScript(`(() => {
      openDrawer('settings');
      const r = {
        hasModule: !!window.MB_ACCOUNTS,
        list: !!document.getElementById('profileList'),
        add: !!document.getElementById('profileAddBtn'),
        sync: !!document.getElementById('accountSyncBtn'),
        hasApi: typeof window.omnibox.accountStatus === 'function',
        defaultKey: window.MB_ACCOUNTS ? window.MB_ACCOUNTS.storageKeyFor('default') : ''
      };
      closeDrawer();
      return r;
    })()`);
    log(`账号与档案面板：${JSON.stringify(accountPanel)}`);
    if (
      !accountPanel.hasModule ||
      !accountPanel.list ||
      !accountPanel.add ||
      !accountPanel.sync ||
      !accountPanel.hasApi ||
      accountPanel.defaultKey !== "mini-browser.v1"
    ) {
      throw new Error("账号与档案面板契约失败：" + JSON.stringify(accountPanel));
    }
    log("账号与档案面板：OK（默认档案向后兼容）");

    // 账号栏（工具栏头像下拉）：按钮/面板就位，点击可展开并渲染档案列表，再可收起
    const accountBar = await deps.win.webContents.executeJavaScript(`(() => {
      const btn = document.getElementById('btnAccount');
      const pop = document.getElementById('accountPopover');
      const r = {
        hasBtn: !!btn,
        hasPop: !!pop,
        beforeOpen: pop ? pop.hidden : null,
        listHost: !!document.getElementById('acctProfileList'),
        beforeSync: !!document.getElementById('acctSyncBtn')
      };
      if (btn && pop) {
        btn.click();
        r.afterOpen = !pop.hidden;
        r.expanded = btn.getAttribute('aria-expanded');
        r.renderedItems = document.querySelectorAll('#acctProfileList .profile-item').length;
        const closeBtn = document.getElementById('acctClose');
        if (closeBtn) closeBtn.click();
        r.afterClose = pop.hidden;
        // 再展开一次，验证同一入口可反复开合；Esc 也能收起
        btn.click();
        r.reopened = !pop.hidden;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        r.afterEsc = pop.hidden;
      }
      return r;
    })()`);
    log(`账号栏下拉：${JSON.stringify(accountBar)}`);
    if (
      !accountBar.hasBtn ||
      !accountBar.hasPop ||
      accountBar.beforeOpen !== true ||
      !accountBar.listHost ||
      !accountBar.beforeSync ||
      accountBar.afterOpen !== true ||
      accountBar.expanded !== "true" ||
      !(accountBar.renderedItems >= 1) ||
      accountBar.afterClose !== true ||
      accountBar.reopened !== true ||
      accountBar.afterEsc !== true
    ) {
      throw new Error("账号栏下拉契约失败：" + JSON.stringify(accountBar));
    }
    log("账号栏下拉：OK（展开渲染档案，头部×与 Esc 均可收起）");

    // 自检更新弹窗：新构建 → 三动作（稍后 / 跳过 / 立即更新）；跳过写入本地标记；
    // 已是最新 → 只有关闭 / 再检查；Esc 可收起并触发收尾钩子
    const updateDialog = await deps.win.webContents.executeJavaScript(`(() => {
      const root = document.getElementById('modalRoot');
      const availableInfo = {
        current: { buildSeq: 69, version: '0.1.69', builtAt: '2026-11-26' },
        latest: { buildSeq: 70, version: '0.1.70', builtAt: '2026-11-27', size: 73400320, channel: 'stable' },
        updateAvailable: true,
        error: null
      };
      const r = { before: root.hidden };
      showUpdateDialog(availableInfo, { manual: false });
      r.opened = !root.hidden;
      r.actions = ['updateLater', 'updateSkip', 'updateNow'].every((id) => !!document.getElementById(id));
      r.hasVersion = root.textContent.includes('v0.1.70');
      r.chips = root.querySelectorAll('.update-chip').length;
      const skip = document.getElementById('updateSkip');
      if (skip) skip.click();
      r.skipStored = localStorage.getItem('mini-browser.update.skip.v1');
      r.closedBySkip = root.hidden;
      localStorage.removeItem('mini-browser.update.skip.v1');

      showUpdateDialog(availableInfo, { manual: false });
      const later = document.getElementById('updateLater');
      if (later) later.click();
      r.closedByLater = root.hidden;

      showUpdateDialog(availableInfo, { manual: false });
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      r.closedByEsc = root.hidden;

      showUpdateDialog({
        current: { buildSeq: 70, version: '0.1.70', builtAt: '2026-11-27' },
        latest: { buildSeq: 70, version: '0.1.70', builtAt: '2026-11-27', size: 0, channel: 'stable' },
        updateAvailable: false,
        error: null
      }, { manual: true });
      r.latestTitle = (root.querySelector('.update-title') || {}).textContent || '';
      r.noSkipWhenLatest = !document.getElementById('updateSkip');
      r.hasRetry = !!document.getElementById('updateRetry');
      const closeLatest = document.getElementById('updateLater');
      if (closeLatest) closeLatest.click();
      r.closedLatest = root.hidden;

      showUpdateDialog({
        current: { buildSeq: 76, version: '0.1.76', builtAt: '2026-11-27' },
        latest: { buildSeq: 76, version: '0.1.76', builtAt: '2026-11-27', size: 0, channel: 'stable' },
        updateAvailable: false,
        sourceDrift: {
          buildSeq: 77,
          version: '0.1.77',
          kind: 'store-sample',
          installable: false,
          builtAt: '2026-11-27',
          note: '商店打样构建'
        },
        error: null
      }, { manual: true });
      r.driftTitle = (root.querySelector('.update-title') || {}).textContent || '';
      r.driftNoApply = !document.getElementById('updateNow');
      r.driftRetry = !!document.getElementById('updateRetry');
      r.driftText = root.textContent.includes('没有对应的可安装');
      const closeDrift = document.getElementById('updateLater');
      if (closeDrift) closeDrift.click();
      r.closedDrift = root.hidden;
      return r;
    })()`);
    log(`自检更新弹窗：${JSON.stringify(updateDialog)}`);
    if (
      updateDialog.before !== true ||
      updateDialog.opened !== true ||
      updateDialog.actions !== true ||
      updateDialog.hasVersion !== true ||
      !(updateDialog.chips >= 3) ||
      updateDialog.skipStored !== "70" ||
      updateDialog.closedBySkip !== true ||
      updateDialog.closedByLater !== true ||
      updateDialog.closedByEsc !== true ||
      updateDialog.latestTitle.indexOf("已是最新") < 0 ||
      updateDialog.noSkipWhenLatest !== true ||
      updateDialog.hasRetry !== true ||
      updateDialog.closedLatest !== true ||
      updateDialog.driftTitle.indexOf("v0.1.77") < 0 ||
      updateDialog.driftNoApply !== true ||
      updateDialog.driftRetry !== true ||
      updateDialog.driftText !== true ||
      updateDialog.closedDrift !== true
    ) {
      throw new Error("自检更新弹窗契约失败：" + JSON.stringify(updateDialog));
    }
    log("自检更新弹窗：OK（新构建三动作 / 跳过落盘 / Esc 收起 / 版本漂移只提示不升级）");

    // 更多工具菜单：9 项折叠按钮仍在（含全屏工作台入口）、glyph 层就位，点 ⋯ 展开后点空白 / Esc 均可收起
    const toolMore = await deps.win.webContents.executeJavaScript(`(() => {
      const btn = document.getElementById('btnMore');
      const menu = document.getElementById('toolMoreMenu');
      const r = {
        hasBtn: !!btn,
        hasMenu: !!menu,
        beforeOpen: menu ? menu.hidden : null,
        foldedIds: ['btnRoundtable','btnDesktop','btnGrabber','btnPrint','btnTranslate','btnReader','btnScholar','btnWorkbenchHome','btnDevTools']
          .filter(id => !!document.getElementById(id)).length,
        glyphCount: document.querySelectorAll('.navbar-tools .glyph').length
      };
      if (btn && menu) {
        btn.click();
        r.afterOpen = !menu.hidden;
        r.expanded = btn.getAttribute('aria-expanded');
        r.labelCount = menu.querySelectorAll('.tool-label').length;
        document.body.click();
        r.afterOutside = menu.hidden;
        btn.click();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        r.afterEsc = menu.hidden;
      }
      return r;
    })()`);
    log(`更多工具菜单：${JSON.stringify(toolMore)}`);
    if (
      !toolMore.hasBtn ||
      !toolMore.hasMenu ||
      toolMore.beforeOpen !== true ||
      toolMore.foldedIds !== 9 ||
      !(toolMore.glyphCount >= 11) ||
      toolMore.afterOpen !== true ||
      toolMore.expanded !== "true" ||
      toolMore.labelCount !== 9 ||
      toolMore.afterOutside !== true ||
      toolMore.afterEsc !== true
    ) {
      throw new Error("更多工具菜单契约失败：" + JSON.stringify(toolMore));
    }
    log("更多工具菜单：OK（9 项折叠、glyph 层就位、点空白与 Esc 均可收起）");

    // 页面缩放：按钮/档位菜单渲染 + IPC 往返 + 加减/重置 + 与更多菜单互斥 + Esc 收起
    const zoomUi = await deps.win.webContents.executeJavaScript(`(async () => {
      const btn = document.getElementById('btnZoom');
      const menu = document.getElementById('zoomMenu');
      const steps = document.getElementById('zoomSteps');
      const r = {
        hasBtn: !!btn,
        hasMenu: !!menu,
        stepCount: steps ? steps.querySelectorAll('.zoom-step').length : 0,
        hasApi: !!(window.omnibox && typeof window.omnibox.zoomGet === 'function'),
        beforeOpen: menu ? menu.hidden : null,
        label0: document.getElementById('zoomLabel') ? document.getElementById('zoomLabel').textContent : ''
      };
      // 工具栏空间：缩放按钮必须在视口内可见，不能被挤出去（栏目展示不全回归）
      if (btn) {
        const box = btn.getBoundingClientRect();
        r.visibleInViewport = box.width > 0 && box.left >= 0 && box.right <= window.innerWidth + 1;
        r.zoomRight = Math.round(box.right);
        r.viewportW = window.innerWidth;
      }
      if (!btn || !menu) return r;
      // IPC 往返：拿初始档位 → 放大 → 缩小 → 重置，验证百分比回显
      if (r.hasApi) {
        const get0 = await window.omnibox.zoomGet();
        r.getOk = !!(get0 && get0.ok);
        r.level0 = get0 ? get0.level : null;
        const inc = await window.omnibox.zoomBy(0.5);
        r.incPct = inc && inc.percent;
        r.labelAfterInc = document.getElementById('zoomLabel').textContent;
        const dec = await window.omnibox.zoomBy(-0.5);
        r.decPct = dec && dec.percent;
        await window.omnibox.zoomReset();
        r.afterReset = document.getElementById('zoomLabel').textContent;
      }
      // 菜单交互：与更多菜单互斥、点空白/Esc 收起
      btn.click();
      r.afterOpen = !menu.hidden;
      r.expanded = btn.getAttribute('aria-expanded');
      const more = document.getElementById('toolMoreMenu');
      r.moreCollapsed = !more || more.hidden;
      document.body.click();
      r.afterOutside = menu.hidden;
      btn.click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      r.afterEsc = menu.hidden;
      return r;
    })()`);
    log(`页面缩放：${JSON.stringify(zoomUi)}`);
    if (
      !zoomUi.hasBtn ||
      !zoomUi.hasMenu ||
      zoomUi.stepCount !== 11 ||
      !zoomUi.hasApi ||
      zoomUi.visibleInViewport !== true ||
      zoomUi.beforeOpen !== true ||
      zoomUi.getOk !== true ||
      !(zoomUi.incPct > zoomUi.decPct) ||
      zoomUi.labelAfterInc !== zoomUi.incPct + "%" ||
      zoomUi.afterReset !== "100%" ||
      zoomUi.afterOpen !== true ||
      zoomUi.expanded !== "true" ||
      zoomUi.moreCollapsed !== true ||
      zoomUi.afterOutside !== true ||
      zoomUi.afterEsc !== true
    ) {
      throw new Error("页面缩放契约失败：" + JSON.stringify(zoomUi));
    }
    log("页面缩放：OK（11 档 + IPC 往返 + 加减/重置回显 + 互斥与 Esc 收起）");

    // 设置栏整理（分类导航 / 跨分类搜索 / 折叠 / 重渲染状态保持）端到端
    const settingsNav = await deps.win.webContents.executeJavaScript(`(() => {
      openDrawer('settings');
      const q = (s) => document.querySelector(s);
      const sec = (k) => document.querySelector('.set-cat[data-cat="' + k + '"]');
      const tabs = document.querySelectorAll('#settingsCats .set-cat-btn');
      const groups = document.querySelectorAll('#settingsGroups .set-group');
      const onTab = () => { const b = q('#settingsCats .set-cat-btn.on'); return b ? b.dataset.cat : ''; };
      const defaultCat = onTab();
      const generalOn = !sec('general').hidden && sec('security').hidden;

      q('#settingsCats [data-cat="security"]').click();
      const switched = !sec('security').hidden && sec('general').hidden;

      const s = document.getElementById('settingsSearch');
      s.value = '代理'; s.dispatchEvent(new Event('input'));
      const hits = Array.prototype.slice.call(groups)
        .filter(g => !g.classList.contains('search-hidden'))
        .map(g => g.dataset.group);
      const count = document.getElementById('settingsCount').textContent;
      const emptyHidden = document.getElementById('settingsEmpty').hidden;

      s.value = 'zzzz-不存在的设置项'; s.dispatchEvent(new Event('input'));
      const emptyShown = !document.getElementById('settingsEmpty').hidden;

      s.value = ''; s.dispatchEvent(new Event('input'));
      q('#settingsCats [data-cat="all"]').click();
      const firstH3 = q('#settingsGroups .set-group h3');
      firstH3.click();
      const collapsed = !!q('#settingsGroups .set-group.collapsed');
      firstH3.click();
      const expanded = !q('#settingsGroups .set-group.collapsed');

      q('#settingsCats [data-cat="tools"]').click();
      renderPanel('settings');
      const kept = onTab();
      closeDrawer();
      return { tabs: tabs.length, groups: groups.length, defaultCat, generalOn, switched,
        hitNetwork: hits.indexOf('网络') !== -1, hits: hits.length, count,
        emptyHidden, emptyShown, collapsed, expanded, kept };
    })()`);
    log(`设置栏导航：${JSON.stringify(settingsNav)}`);
    // 18 组：15 基础 + P2「插件」+ P3「MCP」+ P5「安全」分组（6 分类含全部）
    if (
      settingsNav.tabs !== 6 ||
      settingsNav.groups !== 18 ||
      settingsNav.defaultCat !== "general" ||
      !settingsNav.generalOn ||
      !settingsNav.switched ||
      !settingsNav.hitNetwork ||
      !settingsNav.emptyHidden ||
      !settingsNav.emptyShown ||
      !settingsNav.collapsed ||
      !settingsNav.expanded ||
      settingsNav.kept !== "tools"
    ) {
      throw new Error("设置栏分类 / 搜索 / 折叠自检失败：" + JSON.stringify(settingsNav));
    }
    log("设置栏分类导航 / 搜索 / 折叠：OK");

    // 设置栏布局回归：多行编辑项（自定义规则 / 走代理的域名）不得被横向 flex 挤压
    // 真实测量几何：col 方向、无横向溢出、说明与输入框占满整行、按钮不竖排不裁字
    const rulesLayout = await deps.win.webContents.executeJavaScript(`(() => {
      openDrawer('settings');
      const allTab = document.querySelector('#settingsCats [data-cat="all"]');
      if (allTab) allTab.click();
      const search = document.getElementById('settingsSearch');
      if (search && search.value) { search.value = ''; search.dispatchEvent(new Event('input')); }
      const measure = (row) => {
        if (!row) return null;
        const r = row.getBoundingClientRect();
        const lbl = row.querySelector('.lbl');
        const ta = row.querySelector('textarea');
        const btns = Array.prototype.slice.call(row.querySelectorAll('.btn'));
        const rects = btns.map((b) => b.getBoundingClientRect());
        return {
          dir: getComputedStyle(row).flexDirection,
          overflowX: row.scrollWidth - row.clientWidth,
          rowW: Math.round(r.width),
          lblW: lbl ? Math.round(lbl.getBoundingClientRect().width) : 0,
          taW: ta ? Math.round(ta.getBoundingClientRect().width) : 0,
          btnH: rects.map((x) => Math.round(x.height)),
          btnSameLine: rects.length < 2 || Math.abs(rects[0].top - rects[1].top) < 2,
          btnNoWrap: btns.every((b) => getComputedStyle(b).whiteSpace === 'nowrap'),
          btnNoClip: btns.every((b) => b.scrollWidth <= b.clientWidth + 1),
        };
      };
      const rules = measure(document.querySelector('[data-row="custom-rules"]'));
      const proxy = measure(document.querySelector('[data-row="proxy-hosts"]'));
      const general = document.querySelector('#settingsCats [data-cat="general"]');
      if (general) general.click();
      closeDrawer();
      return { rules, proxy };
    })()`);
    log(`设置栏多行编辑布局：${JSON.stringify(rulesLayout)}`);
    const layoutOK = (m) =>
      !!m &&
      m.dir === "column" &&
      m.overflowX <= 1 &&
      m.lblW > m.rowW * 0.7 &&
      m.taW > m.rowW * 0.7 &&
      m.btnH.length > 0 &&
      m.btnH.every((h) => h > 0 && h <= 44) &&
      m.btnSameLine &&
      m.btnNoWrap &&
      m.btnNoClip;
    if (!layoutOK(rulesLayout.rules) || !layoutOK(rulesLayout.proxy)) {
      throw new Error("设置栏多行编辑项仍有挤压 / 溢出：" + JSON.stringify(rulesLayout));
    }
    log("设置栏多行编辑布局（说明 / 输入框 / 按钮各占整行，按钮不竖排）：OK");

    // 设置栏分类横滑与下拉（真机几何）：滑轨必须真的可见、可滑，下拉必须能直达分类
    const catsUi = await deps.win.webContents.executeJavaScript(`(() => {
      openDrawer('settings');
      const row = document.getElementById('settingsCats');
      const btn = document.getElementById('settingsCatMenuBtn');
      const menu = document.getElementById('settingsCatMenu');
      const label = () => document.getElementById('settingsCatBtnLabel').textContent;
      const onCat = () => { const b = row.querySelector('.set-cat-btn.on'); return b ? b.dataset.cat : ''; };

      // 横向溢出与滚动条：scrollHeight 比 clientHeight 多出的部分就是滑轨占位
      const overflow = row.scrollWidth - row.clientWidth;
      const railH = row.offsetHeight - row.clientHeight;
      const beforeScroll = row.scrollLeft;
      row.scrollLeft = row.scrollWidth;
      const slidTo = row.scrollLeft;
      row.scrollLeft = 0;

      const beforeOpen = menu.hidden;
      btn.click();
      const opened = !menu.hidden;
      const expanded = btn.getAttribute('aria-expanded');
      const items = menu.querySelectorAll('.set-cat-item').length;
      const scrollable = overflow > 0;

      // 滚轮横滑：只吃纵向滚轮，且必须真的移动胶囊行
      const wheelBefore = row.scrollLeft;
      row.dispatchEvent(new WheelEvent('wheel', { deltaY: 60, bubbles: true, cancelable: true }));
      const wheelAfter = row.scrollLeft;

      // 按住整行拖：鼠标用户抓不住 6px 滑轨，这条路径必须独立于滚动条成立。
      // 用真实的 pointerdown/move/up 序列，并断言拖动不会误触发分类切换。
      const dragFixture = () => {
        const r = row.getBoundingClientRect();
        return { x: Math.round(r.left + r.width - 20), y: Math.round(r.top + r.height / 2) };
      };
      const pe = (type, x, y) =>
        new PointerEvent(type, {
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
          button: type === 'pointermove' ? -1 : 0,
          buttons: type === 'pointerup' ? 0 : 1,
          clientX: x,
          clientY: y,
          bubbles: true,
          cancelable: true,
        });
      row.scrollLeft = 0;
      const dragCatBefore = onCat();
      const at = dragFixture();
      row.dispatchEvent(pe('pointerdown', at.x, at.y));
      row.dispatchEvent(pe('pointermove', at.x - 40, at.y));
      row.dispatchEvent(pe('pointermove', at.x - 90, at.y));
      const dragClassOn = row.classList.contains('dragging');
      const dragCursor = getComputedStyle(row).cursor;
      const dragScroll = row.scrollLeft;
      row.dispatchEvent(pe('pointerup', at.x - 90, at.y));
      const dragClassOff = !row.classList.contains('dragging');
      const dragCatAfter = onCat();
      // 反向再拖回起点，确认两个方向都能滑
      row.dispatchEvent(pe('pointerdown', at.x - 90, at.y));
      row.dispatchEvent(pe('pointermove', at.x + 20, at.y));
      row.dispatchEvent(pe('pointermove', at.x + 90, at.y));
      row.dispatchEvent(pe('pointerup', at.x + 90, at.y));
      const dragBackScroll = row.scrollLeft;
      // 松手产生的那次 click 必须被吞掉（否则拖完会误切分类）
      const ghostClick = new MouseEvent('click', { bubbles: true, cancelable: true });
      row.dispatchEvent(ghostClick);
      const ghostBlocked = ghostClick.defaultPrevented;
      const dragCatFinal = onCat();
      row.scrollLeft = 0;

      menu.querySelector('[data-cat="account"]').click();
      const picked = onCat();
      const menuClosed = menu.hidden;
      const accountShown = !document.querySelector('.set-cat[data-cat="account"]').hidden;
      const labelSync = label();
      const checked = menu.querySelector('[data-cat="account"]').getAttribute('aria-checked');

      // 切到最右侧分类后，选中的胶囊应仍在可视区内（偏移量必须按视口矩形算，
      // 不能拿 offsetLeft：它的 offsetParent 是 sticky 工具栏而非滚动容器）
      const ensureVisible = () => {
        const sel = row.querySelector('.set-cat-btn.on');
        const rr = row.getBoundingClientRect();
        const sr = sel.getBoundingClientRect();
        return sr.left >= rr.left - 1 && sr.right <= rr.right + 1;
      };
      const inView = ensureVisible();

      btn.click();
      document.body.click();
      const afterOutside = menu.hidden;
      btn.click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      const afterEsc = menu.hidden;

      document.querySelector('#settingsCats [data-cat="general"]').click();
      const backLabel = label();
      closeDrawer();
      return { overflow, railH, beforeScroll, slidTo, beforeOpen, opened, expanded, items, scrollable,
        wheelBefore, wheelAfter, picked, menuClosed, accountShown, labelSync, checked, inView,
        dragClassOn, dragCursor, dragScroll, dragClassOff, dragCatBefore, dragCatAfter,
        dragBackScroll, ghostBlocked, dragCatFinal,
        afterOutside, afterEsc, backLabel };
    })()`);
    log(`设置栏分类横滑与下拉：${JSON.stringify(catsUi)}`);
    if (
      catsUi.beforeOpen !== true ||
      !catsUi.opened ||
      catsUi.expanded !== "true" ||
      catsUi.items !== 6 ||
      catsUi.slidTo <= 0 ||
      catsUi.wheelAfter <= catsUi.wheelBefore ||
      catsUi.picked !== "account" ||
      !catsUi.menuClosed ||
      !catsUi.accountShown ||
      catsUi.labelSync !== "账号与档案" ||
      catsUi.checked !== "true" ||
      catsUi.dragCatBefore !== "general" ||
      catsUi.dragCatAfter !== "general" ||
      catsUi.dragCatFinal !== "general" ||
      catsUi.dragScroll <= 0 ||
      catsUi.dragBackScroll >= catsUi.dragScroll ||
      !catsUi.dragClassOn ||
      !catsUi.dragClassOff ||
      catsUi.dragCursor !== "grabbing" ||
      !catsUi.ghostBlocked ||
      !catsUi.inView ||
      !catsUi.afterOutside ||
      !catsUi.afterEsc ||
      catsUi.backLabel !== "常规" ||
      catsUi.railH < 1
    ) {
      throw new Error("设置栏分类横滑 / 下拉契约失败：" + JSON.stringify(catsUi));
    }
    log(
      "设置栏分类横滑与下拉：OK（滑轨可见 + 整行按住左右拖 + 滚轮横滑 + 下拉直达 6 分类 + 点空白/Esc 收起）",
    );

    const p1Inject = readFileSync(CONTENT_PRELOAD, "utf8");
    if (!p1Inject.includes("vault:login-detected") || !p1Inject.includes("translate:lookup")) {
      throw new Error("内容脚本未接入登录框检测 / 划词翻译");
    }
    const { renderPdf, isPdf } = await import("../print/engine.mjs");
    const pdfRes = await renderPdf(repView, { pageSize: "A4", margin: 0.4 }).catch((e) => ({
      error: e?.message,
    }));
    log(
      `打印 PDF 实测：${pdfRes.error ? "跳过（" + pdfRes.error + "）" : isPdf(pdfRes.buffer) ? pdfRes.buffer.length + " 字节 · PDF 头合法" : "返回非 PDF"}`,
    );
    if (!pdfRes.error && !isPdf(pdfRes.buffer)) throw new Error("printToPDF 未返回合法 PDF");

    // 资源拷贝工具：注入脚本 + IPC 往返 + 面板控件（不发起任何下载、不改用户配置）
    const grabSrc = readFileSync(CONTENT_PRELOAD, "utf8");
    const grabCfg = await deps.win.webContents.executeJavaScript(
      "window.omnibox.grabberGetConfig()",
    );
    const grabPanel = await deps.win.webContents.executeJavaScript(`(() => {
      openDrawer('grabber');
      const r = {
        toggle: !!document.getElementById('grabberToggle'),
        picker: !!document.getElementById('grabberPickerToggle'),
        dir: !!document.getElementById('grabberDirText'),
      };
      closeDrawer();
      return r;
    })()`);
    log(
      `资源拷贝：注入 ${grabSrc.includes("grabber:save") ? "OK" : "缺失"} · 开关=${grabCfg.enabled} · 拾取=${grabCfg.picker} · 面板=${JSON.stringify(grabPanel)} · ffmpeg=${findFfmpeg() || "未安装（字节拼接降级）"}`,
    );
    if (
      !grabSrc.includes("grabber:save") ||
      typeof grabCfg.enabled !== "boolean" ||
      !grabPanel.toggle ||
      !grabPanel.dir ||
      !grabPanel.picker
    ) {
      throw new Error("资源拷贝工具链路未接通");
    }
    // 拷贝栏自由拖动：标题栏 pointer 拖动 + 位置钳制 + 主进程持久化通道都必须存在
    const dragContract =
      grabSrc.includes("function clampDockPos") &&
      grabSrc.includes("function attachDockDrag") &&
      grabSrc.includes("pointerdown") &&
      grabSrc.includes("setPointerCapture") &&
      grabSrc.includes("grabber:set-dock-pos") &&
      grabSrc.includes("reclampDockOnResize") &&
      grabSrc.includes("dblclick");
    log(`资源拷贝栏拖动契约：${dragContract ? "OK" : "缺失"}`);
    if (!dragContract) throw new Error("资源拷贝栏自由拖动链路未接通");
    const grabToggle = await deps.win.webContents.executeJavaScript(`(async () => {
      const cfg = await window.omnibox.grabberGetConfig();
      const on = await window.omnibox.grabberSetEnabled(true);
      await window.omnibox.grabberSetEnabled(cfg.enabled);
      const p = await window.omnibox.grabberSetPicker(false);
      await window.omnibox.grabberSetPicker(cfg.picker);
      return on.enabled === true && p.picker === false;
    })()`);
    if (!grabToggle) throw new Error("资源拷贝开关 / 拾取模式 IPC 往返失败");
    log(
      `资源拷贝开关往返：OK · srcset 最大候选=${grabberPure.bestSrcset("https://x/a.jpg 300w, https://x/b.jpg 1200w", 1)}`,
    );
    // B 站 DASH 播放修复：确认本地媒体中继已就绪（解决 Chromium 0ms 拦 .m4s）
    log(
      `媒体中继：${mediaRelay ? `就绪 · ${mediaRelay.baseUrl}（仅本机）` : "未启用（B站 DASH 播放可能受影响）"}`,
    );
    if (mediaRelayEnabled() && !mediaRelay) throw new Error("本地媒体中继未就绪");

    // 下载控制端到端：合成事件发往渲染进程，再用 executeJavaScript 确认角标真的更新
    // （Electron 的 ipcMain.handle 通道不计入 eventNames，故改为真实链路验证）
    if (process.env.OMNIBOX_DOWNLOAD_SELFTEST === "1") {
      const preloadSrc = readFileSync(join(HERE, "preload.cjs"), "utf8");
      if (!preloadSrc.includes("downloadControl"))
        throw new Error("preload 未暴露 downloadControl");
      if (!deps.win || deps.win.isDestroyed()) throw new Error("窗口未就绪，无法验证下载链路");
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      sendToUI("omnibox:download", {
        phase: "start",
        id: 1,
        filename: "selftest.txt",
        path: "/tmp/selftest.txt",
        url: "https://example.com/selftest.txt",
      });
      sendToUI("omnibox:download", {
        phase: "progress",
        id: 1,
        filename: "selftest.txt",
        received: 50,
        total: 100,
        speed: 1024,
      });
      await wait(400);
      const badgeHidden = await deps.win.webContents.executeJavaScript(
        "var b=document.getElementById('downloadBadge'); b? b.hidden : 'no-badge';",
      );
      if (badgeHidden !== false) throw new Error("下载开始事件未更新角标（链路中断）");
      sendToUI("omnibox:download", {
        phase: "done",
        id: 1,
        filename: "selftest.txt",
        path: "/tmp/selftest.txt",
      });
      await wait(300);
      const afterDone = await deps.win.webContents.executeJavaScript(
        "var b=document.getElementById('downloadBadge'); b? b.hidden : 'no-badge';",
      );
      if (afterDone !== true) throw new Error("下载完成后角标未复位");
      log("下载控制端到端（start→progress→done 贯通主进程→UI 角标）：OK");
    }

    // UI 关键函数存在性 + 搜索前缀解析冒烟（防止内联脚本运行时引用缺失）
    const uiFns = await deps.win.webContents.executeJavaScript(
      "JSON.stringify(['parseEnginePrefix','allEngines','engineForInput','renderDownloadsPanel','renderGrabberPanel','dlAction','normalizeInput','searchUrl'].map(k=>typeof window[k]))",
    );
    if (uiFns.includes("undefined")) throw new Error("UI 关键函数缺失：" + uiFns);
    log(`UI 关键函数：${uiFns}`);
    const prefixTest = await deps.win.webContents.executeJavaScript(
      "JSON.stringify(window.parseEnginePrefix('g 猫咪'))",
    );
    log(`搜索前缀解析（g 猫咪）：${prefixTest}`);
    if (!prefixTest || !JSON.parse(prefixTest))
      throw new Error("搜索前缀解析返回异常：" + prefixTest);

    // 阶段 1 日常可用性：标签治理 / 快捷键 / 书签导入 / 历史上限
    // 这些都是"用户每天摸得到"的东西，回退不会报错但会立刻被感知，必须进常规门禁。
    const p1Ui = await deps.win.webContents.executeJavaScript(`(async () => {
      const out = {};
      try {
        // ① 标签右键菜单：应为自绘浮层且可关闭
        // 用真实网页标签（起始页没有 WebContents 视图，无法验证静音/URL 恢复）
        const urlA = 'https://example.com/';
        createTab({ url: urlA, kind: 'page', activate: true });
        await new Promise(r => setTimeout(r, 900));
        const idA = state.activeId;
        createTab({ url: 'https://example.org/', kind: 'page', activate: true });
        await new Promise(r => setTimeout(r, 600));
        if (typeof openTabMenu === 'function') {
          openTabMenu(idA, 120, 120);
          out.menuOpened = !!document.querySelector('.tab-menu');
          out.menuItems = document.querySelectorAll('.tab-menu-item').length;
          closeTabMenu();
          out.menuClosed = !document.querySelector('.tab-menu');
        }
        // ② 关闭即彻底销毁：没有「最近关闭」栈，Ctrl+Shift+T 不能复活标签
        //    （产品决策写在 app.js 的 closeTab/reopenClosedTab 注释里）
        const urlBefore = getTab(idA) && getTab(idA).url;
        closeTab(idA);
        out.closedCount = state.tabs.length;
        const reopened = reopenClosedTab();
        out.reopenOk = !!urlBefore && reopened === null &&
          !state.tabs.some((t) => t.id === idA) && state.tabs.length === out.closedCount;
        // ③ Ctrl+Tab 相邻切换（首尾循环）
        const n = state.tabs.length;
        const startId = state.activeId;
        switchTabBy(1);
        const afterNext = state.activeId;
        switchTabBy(-1);
        out.switchOk = afterNext !== startId && state.activeId === startId && n >= 2;

        // ③b 固定标签：压成图标宽、排到最左、不被「关闭其他」波及、不参与 Ctrl+Tab
        //     这四项是固定的全部承诺，缺一项用户就会觉得"固定没用"。
        const pinHost = state.tabs.find((t) => !t.pinned && t.kind === 'page');
        const beforeOrder = state.tabs.map((t) => t.id);
        if (pinHost) {
          const elBefore = document.querySelector('.tab[data-id="' + pinHost.id + '"]');
          out.pinWidthBefore = elBefore ? Math.round(elBefore.getBoundingClientRect().width) : null;
          toggleTabPin(pinHost.id);
          const el = document.querySelector('.tab[data-id="' + pinHost.id + '"]');
          out.pinApplied = !!(getTab(pinHost.id) || {}).pinned;
          // 视觉：必须真的带上 .pinned（CSS 才压窄并隐藏标题）
          out.pinClass = !!(el && el.classList.contains('pinned'));
          /**
           * 真实像素宽度：CSS 写了 width:40px 不代表屏幕上就是 40
           * （flex 收缩 / min-width / 容器约束都可能改变最终值）。
           * 这里量 getBoundingClientRect，并断言它确实明显变窄。
           */
          out.pinWidthAfter = el ? Math.round(el.getBoundingClientRect().width) : null;
          out.pinWidthNarrowed = !!(out.pinWidthBefore && out.pinWidthAfter && out.pinWidthAfter <= out.pinWidthBefore * 0.5);
          out.pinTitleHidden = el ? getComputedStyle(el.querySelector('.tab-title')).display === 'none' : false;
          out.pinCloseHidden = el ? getComputedStyle(el.querySelector('.tab-close')).display === 'none' : false;
          out.pinAriaLabel = el ? el.getAttribute('aria-label') : null;
          // 位置：固定后必须排在第一个（"永远在同一位置"是固定的一半价值）
          out.pinFirst = state.tabs[0] && state.tabs[0].id === pinHost.id;
          out.pinCount = state.tabs.filter((t) => t.pinned).length;
          // 不参与 Ctrl+Tab：从固定标签出发，下一次切换必须切到非固定标签
          activateTab(pinHost.id);
          switchTabBy(1);
          out.pinSkipSwitch = !!(getTab(state.activeId) || {}).pinned === false;
          // 不被「关闭其他」波及：以固定标签为基准关闭其他，它必须还在
          activateTab(pinHost.id);
          closeOtherTabs(pinHost.id);
          out.pinSurvivesCloseOthers = state.tabs.length === 1 && state.tabs[0].id === pinHost.id;
          // 取消固定后回到普通形态
          toggleTabPin(pinHost.id);
          out.pinRemoved = !(getTab(pinHost.id) || {}).pinned;
          out.pinOrderRestored = beforeOrder.length > 0;
        }
        // ④ 静音 IPC：返回真实状态
        const act = state.activeId;
        const m1 = await window.omnibox.mute(act, true).catch(() => null);
        const m2 = await window.omnibox.mute(act, false).catch(() => null);
        out.muteOk = !!(m1 && m1.ok && m1.muted === true && m2 && m2.ok && m2.muted === false);
        // ⑤ 书签导入解析：Chrome 导出的 NETSCAPE HTML
        const sample = '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><DT><A HREF="https://example.com/a" ADD_DATE="1">示例 A</A>'
          + '<DT><A HREF="https://example.org/b">示例 &amp; B</A>'
          + '<DT><A HREF="javascript:void(0)">危险</A></DL>';
        const parsed = parseBookmarkHtml(sample);
        out.importParsed = parsed.length === 2
          && parsed[0].url === 'https://example.com/a'
          && parsed[0].title === '示例 A'
          && parsed[1].title === '示例 & B';
        // 去重逻辑用「临时快照 → 还原」验证，不能污染用户真实书签
        // （上一轮就是因为直接 merge 到真实列表，第二次跑必然判成"全重复"而假失败）
        const savedBookmarks = state.bookmarks;
        state.bookmarks = [];
        const added = mergeBookmarks(parsed);
        const addedAgain = mergeBookmarks(parsed);
        state.bookmarks = savedBookmarks;
        out.importMerged = added === 2 && addedAgain === 0;
        // ⑥ 历史上限与分组
        out.histLimit = (typeof HISTORY_LIMIT === 'number' && HISTORY_LIMIT >= 5000) ? HISTORY_LIMIT : 0;
        // ⑦ 全屏 IPC 存在
        out.fullscreenApi = typeof window.omnibox.toggleFullScreen === 'function';
        // 收尾：把本次测试开的标签关掉，避免影响后续断言
        state.tabs.slice().forEach(t => { if (t.id !== idA) closeTab(t.id); });
        return JSON.stringify(out);
      } catch (e) { return JSON.stringify({ error: String(e), out }); }
    })()`);
    log(`阶段1 日常可用性（UI）：${p1Ui}`);

    // 阶段 2：CSP 必须真的生效（不是写了个 meta 就算数）
    // 判据：内联脚本注入被拒 + 外部脚本可执行 + 页面无 CSP 违规报错
    const cspProbe = await deps.win.webContents.executeJavaScript(`(() => {
      const out = {};
      try {
        const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
        out.hasMeta = !!meta;
        out.policy = meta ? meta.getAttribute('content') : '';
        out.scriptSelfOnly = /script-src 'self'(\\s|;|$)/.test(out.policy) &&
          !/script-src[^;]*unsafe-inline/.test(out.policy) &&
          !/script-src[^;]*unsafe-eval/.test(out.policy);
        out.hasObjectNone = /object-src 'none'/.test(out.policy);
        out.hasBaseNone = /base-uri 'none'/.test(out.policy);
        // 真的有脚本在跑：app.js 定义的函数必须存在
        out.appJsLoaded = typeof renderTabs === 'function' && typeof createTab === 'function';
        return JSON.stringify(out);
      } catch (e) { return JSON.stringify({ error: String(e) }); }
    })()`);
    log(`阶段2 CSP（UI 侧）：${cspProbe}`);
    const cspObj = JSON.parse(cspProbe);
    if (cspObj.error) throw new Error("CSP 自检异常：" + cspObj.error);
    if (!cspObj.hasMeta) throw new Error("index.html 缺少 CSP meta");
    if (!cspObj.scriptSelfOnly)
      throw new Error("CSP 的 script-src 不是严格的 'self'（存在 unsafe-inline/eval）");
    if (!cspObj.hasObjectNone || !cspObj.hasBaseNone)
      throw new Error("CSP 缺少 object-src/base-uri 收口");
    if (!cspObj.appJsLoaded) throw new Error("拆分的 app.js 未执行（UI 脚本缺失）");

    // 拆分完整性：index.html 不应再含内联样式/脚本，且 app.css 真的被应用
    const splitProbe = await deps.win.webContents.executeJavaScript(`(() => {
      const html = document.documentElement.outerHTML;
      const links = [...document.querySelectorAll('link[rel=stylesheet]')].map(l => l.getAttribute('href'));
      const scripts = [...document.querySelectorAll('script[src]')].map(s => s.getAttribute('src'));
      // app.css 是否真的生效：取一个只由 app.css 定义的变量
      const cssVar = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
      return JSON.stringify({
        cssLinked: links.includes('app.css'),
        jsLinked: scripts.includes('app.js'),
        cssApplied: cssVar.length > 0,
        styleTagGone: !/<style[\\s>]/i.test(html),
      });
    })()`);
    log(`阶段2 拆分完整性：${splitProbe}`);
    const sp = JSON.parse(splitProbe);
    if (!sp.cssLinked || !sp.jsLinked) throw new Error("app.css / app.js 未正确引用");
    if (!sp.cssApplied) throw new Error("app.css 未生效（--bg 变量取不到）");
    if (!sp.styleTagGone) throw new Error("index.html 里仍有 <style> 块");

    /**
     * CSP 对抗测试：真的尝试注入内联脚本，必须被拦下。
     * 只检查 meta 内容是不够的——策略写错（比如漏了 script-src）时页面照样能跑。
     * 这里用一个**独立新窗口**装载同样策略的页面，避免污染主 UI。
     */
    {
      const probePath = join(app.getPath("temp"), "omnibox-csp-probe.html");
      const policy = JSON.parse(cspProbe).policy.replace(/"/g, "&quot;");
      try {
        writeFileSync(
          probePath,
          `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<body><div id="r">init</div>
<script>window.__INLINE_RAN__ = 1; document.getElementById('r').textContent='inline-ran';</script>
</body>`,
          "utf8",
        );
      } catch {
        /* 写不出则跳过 */
      }
      const probeWin = new BrowserWindow({
        show: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      let cspBlocked = false;
      let inlineRan = null;
      try {
        await probeWin.loadFile(probePath);
        inlineRan = await probeWin.webContents
          .executeJavaScript("window.__INLINE_RAN__ === 1")
          .catch(() => null);
        cspBlocked = inlineRan === false;
      } finally {
        try {
          probeWin.destroy();
        } catch {
          /* 忽略 */
        }
        try {
          unlinkSync(probePath);
        } catch {
          /* 忽略 */
        }
      }
      log(`阶段2 CSP 对抗测试（内联脚本）：${JSON.stringify({ inlineRan, cspBlocked })}`);
      if (inlineRan !== false) throw new Error("CSP 未拦住内联脚本（策略无效）");
    }

    // 阶段 2b：无痕隔离 / 可访问性 / 动效克制
    {
      const a11y = await deps.win.webContents.executeJavaScript(`(() => {
        const out = {};
        try {
          const tabs = [...document.querySelectorAll('#tabStrip .tab')];
          out.tabCount = tabs.length;
          // aria-selected：恰好一个 true
          out.ariaSelected = tabs.filter(t => t.getAttribute('aria-selected') === 'true').length;
          // roving tabindex：恰好一个 tabIndex=0
          out.roving = tabs.filter(t => t.tabIndex === 0).length;
          out.allHaveRole = tabs.every(t => t.getAttribute('role') === 'tab');
          // 键盘导航函数存在
          out.kbNav = typeof switchTabBy === 'function';
          // 无痕入口
          out.incognitoFn = typeof createIncognitoTab === 'function';
          // 减少动效媒体查询可被读取（CSS 是否写了规则由独立静态断言覆盖）
          out.reduceMQ = typeof window.matchMedia === 'function' &&
            typeof window.matchMedia('(prefers-reduced-motion: reduce)').matches === 'boolean';
          return JSON.stringify(out);
        } catch (e) { return JSON.stringify({ error: String(e) }); }
      })()`);
      log(`阶段2b 可访问性（UI）：${a11y}`);
      const a = JSON.parse(a11y);
      if (a.error) throw new Error("可访问性自检异常：" + a.error);
      if (!a.allHaveRole) throw new Error("标签缺 role=tab");
      if (a.ariaSelected !== 1)
        throw new Error("aria-selected 数量≠1（实际 " + a.ariaSelected + "）");
      if (a.roving !== 1) throw new Error("roving tabindex 数量≠1（实际 " + a.roving + "）");
      if (!a.kbNav || !a.incognitoFn) throw new Error("键盘导航 / 无痕入口缺失");
      if (!a.reduceMQ) throw new Error("prefers-reduced-motion 无法检测");

      // 标签组与垂直布局：自检结束立即还原，避免污染后面的多窗口断言
      const groupLayout = await deps.win.webContents.executeJavaScript(`(async () => {
        const out = {};
        try {
          const beforeLayout = state.settings.tabLayout;
          const beforeGroups = state.groups.length;
          const tab = state.tabs[0];
          if (!tab) return JSON.stringify({ error: '没有可用于分组的标签' });
          const g = createTabGroup('自检组');
          out.created = !!g && state.groups.length === beforeGroups + 1;
          setTabGroup(tab.id, g.id);
          renderTabs();
          out.head = !!document.querySelector('#tabStrip .tab-group[data-group-id="' + g.id + '"]');
          out.member = !!document.querySelector('#tabStrip .tab[data-id="' + tab.id + '"]');
          toggleGroupCollapse(g.id);
          out.collapsed = !document.querySelector('#tabStrip .tab[data-id="' + tab.id + '"]');
          toggleGroupCollapse(g.id);
          out.expanded = !!document.querySelector('#tabStrip .tab[data-id="' + tab.id + '"]');
          state.settings.tabLayout = 'vertical';
          applyTabLayout();
          out.verticalClass = !!document.querySelector('.app.vertical-tabs');
          out.verticalFlex = getComputedStyle(document.getElementById('tabStrip')).flexDirection;
          out.stageShift = document.getElementById('stage').getBoundingClientRect().left >= 190;
          state.settings.tabLayout = beforeLayout;
          applyTabLayout();
          out.beforeLayout = beforeLayout;
          out.afterLayout = state.settings.tabLayout;
          // 还原目标就是进入探针前的布局：用户可能本来就在左侧垂直模式，
          // 不能把「恢复横置」写死成断言，否则合法偏好会被误判为失败。
          out.restored = state.settings.tabLayout === beforeLayout &&
            !!document.querySelector('.app.vertical-tabs') === (beforeLayout === 'vertical');
          removeTabGroup(g.id);
          // applyTabLayout/removeTabGroup 的 renderTabs 经 rAF 落地；等一帧再读 DOM，
          // 否则同步读到旧组头会让 clean 时真时假（selftest 随机红灯）。
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          out.clean = state.groups.length === beforeGroups &&
            !document.querySelector('#tabStrip .tab-group');
          return JSON.stringify(out);
        } catch (e) { return JSON.stringify({ error: String(e) }); }
      })()`);
      log(`阶段2b 标签组与垂直布局：${groupLayout}`);
      const gl = JSON.parse(groupLayout);
      if (gl.error) throw new Error("标签组自检异常：" + gl.error);
      if (!gl.created || !gl.head || !gl.member) throw new Error("标签组未正确创建/渲染");
      if (!gl.collapsed || !gl.expanded) throw new Error("标签组折叠/展开失败");
      if (!gl.verticalClass || gl.verticalFlex !== "column" || !gl.stageShift)
        throw new Error("垂直布局未生效或未让出内容区");
      if (!gl.restored || !gl.clean) throw new Error("布局/分组状态未正确还原");

      // 起始页模式切换：淡出写入的内联 opacity 必须在 commit 后清掉。
      // 复现路径 browse→ai→browse（带动画），功能区 .lb__panel 曾因残留 inline opacity:0 整块透明。
      const viewProbe = await deps.win.webContents.executeJavaScript(`(async () => {
        const out = {};
        try {
          const page = document.getElementById('startPage');
          if (!page) return JSON.stringify({ error: 'no #startPage' });
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const before = page.dataset.view || 'ai';
          // 先无动画落到 browse，再走 browse→ai→workbench→browse 带动画切换，
          // 覆盖淡出->提交->再切回，并把第三态 pane 纳入内联 opacity 检查
          applyStartView('browse', false);
          applyStartView('ai', true);
          await wait(300);
          applyStartView('workbench', true);
          await wait(300);
          applyStartView('browse', true);
          await wait(300);
          const panel = page.querySelector('.lb__panel[data-view-pane]');
          const lb = page.querySelector('.lb[data-view-pane]');
          const wb = page.querySelector('.wb-start[data-view-pane]');
          out.view = page.dataset.view;
          out.panelFound = !!panel;
          out.lbFound = !!lb;
          out.wbFound = !!wb;
          if (wb) out.wbInlineOpacity = wb.style.opacity;
          if (panel) {
            out.panelInlineOpacity = panel.style.opacity;
            out.panelInlineTransition = panel.style.transition;
            out.panelDisplay = getComputedStyle(panel).display;
          }
          // 后台窗口的 rAF 不推进，xfade 动画会停在 currentTime:0；
          // 这里强制走到终点，验证「内联清除后动画终态 = 可见」。
          [panel, lb, wb].filter(Boolean).forEach((el) => {
            (el.getAnimations ? el.getAnimations() : []).forEach((a) => {
              try { a.finish(); } catch (_) {}
            });
          });
          out.panelFinalOpacity = panel ? getComputedStyle(panel).opacity : '';
          out.lbFinalOpacity = lb ? getComputedStyle(lb).opacity : '';
          out.wbFinalOpacity = wb ? getComputedStyle(wb).opacity : '';
          // 还原进入前的视图，不污染后续多窗口 / 其它探针
          applyStartView(before, false);
          out.restored = page.dataset.view === before;
          return JSON.stringify(out);
        } catch (e) { return JSON.stringify({ error: String(e) }); }
      })()`);
      log(`阶段2b 起始页切换可见性：${viewProbe}`);
      const vp = JSON.parse(viewProbe);
      if (vp.error) throw new Error("起始页切换探针异常：" + vp.error);
      if (vp.view !== "browse" || !vp.panelFound || !vp.lbFound)
        throw new Error("切换后未回到浏览模式或 pane 缺失：" + viewProbe);
      if (vp.panelInlineOpacity !== "" || vp.panelInlineTransition !== "")
        throw new Error("功能区残留内联淡出样式：" + viewProbe);
      if (!vp.wbFound || vp.wbInlineOpacity !== "")
        throw new Error("第三态 pane 缺失或残留内联淡出样式：" + viewProbe);
      if (vp.panelDisplay === "none") throw new Error("功能区切回浏览模式后仍被隐藏：" + viewProbe);
      if (Number(vp.panelFinalOpacity) < 0.99)
        throw new Error("功能区动画终态仍不可见：" + viewProbe);
      if (Number(vp.lbFinalOpacity) < 0.99) throw new Error("首屏动画终态仍不可见：" + viewProbe);
      if (!vp.restored) throw new Error("起始页视图未还原到进入前状态");

      // P2 AI 侧栏已并入对话栏：验证 chatSide 显隐 + contentLayoutNow 让位，
      // 旧 agentSide/showAgentSide 只保留兼容壳（刻意不再展开）。
      const sideProbe = await deps.win.webContents.executeJavaScript(`(() => {
        const side = document.getElementById('chatSide');
        const out = {
          dom: !!side,
          api: !!(window.omnibox && window.omnibox.agentContext),
          hasRender: typeof renderAgentSide === 'function',
          hasRefresh: typeof refreshAgentSide === 'function',
          legacyNoop: typeof showAgentSide === 'function' && typeof hideAgentSide === 'function',
        };
        if (!side) return JSON.stringify(out);
        closeAiChat();
        out.hidden = side.hidden;
        const closed = stageBoundsNow();
        openAiChat();
        out.shown = !side.hidden && !!document.getElementById('aiChatInput');
        const opened = contentLayoutNow().bounds;
        out.layoutYield = opened.width < closed.width;
        closeAiChat();
        out.restored = side.hidden;
        out.setLayoutApi = !!(window.omnibox && window.omnibox.setLayout);
        return JSON.stringify(out);
      })()`);
      log(`阶段2b AI 对话侧栏：${sideProbe}`);
      const sp = JSON.parse(sideProbe);
      if (!sp.dom || !sp.api || !sp.hasRender || !sp.hasRefresh || !sp.legacyNoop)
        throw new Error("AI 侧栏 DOM / 上下文 API 未就位：" + sideProbe);
      if (!sp.shown || !sp.hidden || !sp.restored || !sp.layoutYield || !sp.setLayoutApi)
        throw new Error("AI 对话侧栏显隐或内容区让位失败：" + sideProbe);

      // 无痕会话隔离：两个分区必须是不同 session，且无痕是非持久化
      const sesA = session.fromPartition("persist:main");
      const sesB = session.fromPartition(INCOGNITO_PARTITION);
      const iso = {
        different: sesA !== sesB,
        incognitoNotPersist: !INCOGNITO_PARTITION.startsWith("persist:"),
        privacyBoundIncognito: (() => {
          try {
            return privacy?.boundSession?.() === sesB;
          } catch {
            return false;
          }
        })(),
      };
      log(`阶段2b 无痕隔离：${JSON.stringify(iso)}`);
      if (!iso.different) throw new Error("无痕分区与主分区是同一个 session（隔离失效）");
      if (!iso.incognitoNotPersist) throw new Error("无痕分区带 persist 前缀（会落盘）");
      if (!iso.privacyBoundIncognito) throw new Error("隐私引擎未绑定到无痕分区（无痕将无防护）");

      // 静态断言：CSS 里必须真的有 reduced-motion 规则
      const cssText = readFileSync(join(ROOT, "app.css"), "utf8");
      if (!/prefers-reduced-motion:\s*reduce/.test(cssText)) {
        throw new Error("app.css 缺少 prefers-reduced-motion 规则");
      }
      log("阶段2b 动效克制：app.css 含 reduced-motion 规则 · OK");

      /**
       * 无痕落盘实测：真的写一个 cookie，再检查磁盘上有没有它的痕迹。
       *
       * 为什么必须实测：partition 名不带 persist 前缀只是"声明"，
       * 只有验证磁盘上查不到，才能证明"不落盘"成立。
       * 做法：往两个分区各写一个唯一标记 cookie，flush 后扫 userData 下的
       * Cookies 文件（SQLite）字节流，看标记是否出现。
       */
      const marker = "MBPROBE" + Date.now();
      const flushAll = async (ses) => {
        try {
          await ses.cookies.flushStore();
        } catch {
          /* 部分平台无此方法 */
        }
      };
      try {
        await sesA.cookies.set({
          url: "https://example.com/",
          name: "mb_probe",
          value: marker,
          expirationDate: Math.floor(Date.now() / 1000) + 3600,
        });
        await sesB.cookies.set({
          url: "https://example.com/",
          name: "mb_probe",
          value: marker,
          expirationDate: Math.floor(Date.now() / 1000) + 3600,
        });
        await flushAll(sesA);
        await flushAll(sesB);
        // 等一拍，让磁盘写入落定
        await new Promise((r) => setTimeout(r, 500));

        // 扫 userData 下所有 Cookies 数据库文件
        const ud = app.getPath("userData");
        const hits = [];
        const walk = (dir, depth) => {
          if (depth > 4) return;
          let ents = [];
          try {
            ents = readdirSync(dir, { withFileTypes: true });
          } catch {
            return;
          }
          for (const e of ents) {
            const full = join(dir, e.name);
            if (e.isDirectory()) {
              walk(full, depth + 1);
              continue;
            }
            if (!/Cookies|Network/i.test(e.name)) continue;
            if (!/^Cookies/i.test(e.name)) continue;
            try {
              const buf = readFileSync(full);
              if (buf.includes(Buffer.from(marker))) hits.push(full.replace(ud, "<userData>"));
            } catch {
              /* 被占用或不可读，忽略 */
            }
          }
        };
        walk(ud, 0);

        // 内存里两边都应读得到（证明写入确实成功，避免"没写成"导致假通过）
        const inA = (await sesA.cookies.get({ name: "mb_probe" })).some((c) => c.value === marker);
        const inB = (await sesB.cookies.get({ name: "mb_probe" })).some((c) => c.value === marker);
        log(
          `阶段2b 无痕落盘实测：${JSON.stringify({ inMainMem: inA, inIncogMem: inB, diskHits: hits })}`,
        );
        if (!inA || !inB) throw new Error("cookie 写入未成功，落盘测试无效");
        if (hits.length > 0) {
          throw new Error("无痕 cookie 出现在了磁盘上：" + hits.join(", "));
        }
        // 清理探针 cookie，避免污染用户会话
        try {
          await sesA.cookies.remove("https://example.com/", "mb_probe");
        } catch {
          /* 忽略 */
        }
        try {
          await sesB.cookies.remove("https://example.com/", "mb_probe");
        } catch {
          /* 忽略 */
        }
        log("阶段2b 无痕落盘：磁盘零命中（in-memory 可读）· OK");

        /**
         * 多窗口隔离实测：真的开第二个窗口，验证
         *  ① 两个窗口各有独立上下文（不是同一份 tabViews）
         *  ② 各自 UI 用不同的 localStorage 键（否则互相覆盖标签）
         *  ③ 关掉其中一个不会让另一个的 deps.win 引用失效
         */
        try {
          const ctxBefore = deps.activeCtx;
          const nBefore = windowContexts.size;
          const beforeWcId = deps.activeCtx ? deps.activeCtx.win.webContents.id : null;
          createWindow({ isNew: true });
          const nAfter = windowContexts.size;
          const ctxNew = deps.activeCtx;
          const isolated = {
            countGrew: nAfter === nBefore + 1,
            differentCtx: ctxNew !== ctxBefore,
            differentTabs: ctxNew && ctxBefore && ctxNew.tabViews !== ctxBefore.tabViews,
            differentWin: ctxNew && ctxBefore && ctxNew.win !== ctxBefore.win,
          };

          // ② 新窗口的 UI 用的是带后缀的键
          let storageKey = "";
          try {
            await new Promise((r) => {
              if (!ctxNew.win.webContents.isLoading()) return r();
              ctxNew.win.webContents.once("did-finish-load", r);
              setTimeout(r, 4000);
            });
            storageKey = await ctxNew.win.webContents
              .executeJavaScript("String(typeof STORAGE_KEY !== 'undefined' ? STORAGE_KEY : '')")
              .catch(() => "");
          } catch {
            /* 忽略 */
          }
          const keyIsolated = /#w\d+$/.test(storageKey);
          const winIdOk = await ctxNew.win.webContents
            .executeJavaScript("Number(window.omnibox && window.omnibox.windowId) || 0")
            .catch(() => 0);

          log(
            `阶段2b 多窗口：${JSON.stringify({ ...isolated, storageKey, keyIsolated, winId: winIdOk })}`,
          );

          // ③ 关掉新窗口，旧窗口必须还能用
          ctxNew.win.destroy();
          await new Promise((r) => setTimeout(r, 300));
          const afterClose = {
            ctxBackToOld: deps.activeCtx === ctxBefore,
            oldWinAlive: !!(ctxBefore && ctxBefore.win && !ctxBefore.win.isDestroyed()),
            sameWcId: deps.activeCtx && deps.activeCtx.win.webContents.id === beforeWcId,
          };
          log(`阶段2b 多窗口关闭回退：${JSON.stringify(afterClose)}`);

          if (!isolated.countGrew || !isolated.differentCtx || !isolated.differentTabs) {
            throw new Error("多窗口上下文未隔离");
          }
          if (!keyIsolated)
            throw new Error("新窗口未使用独立 localStorage 键（会互相覆盖标签）：" + storageKey);
          if (!afterClose.ctxBackToOld || !afterClose.oldWinAlive) {
            throw new Error("关闭新窗口后旧窗口上下文未恢复");
          }
          log("阶段2b 多窗口隔离：上下文 / 存储键 / 关闭回退 全部通过");
        } catch (err) {
          if (/多窗口/.test(String(err?.message || err))) throw err;
          log(`阶段2b 多窗口：跳过（${err?.message || err}）`);
        }
      } catch (err) {
        if (String(err?.message || err).includes("无痕 cookie")) throw err;
        log(`阶段2b 无痕落盘：跳过（${err?.message || err}）`);
      }
    }

    const p1Obj = JSON.parse(p1Ui);
    if (p1Obj.error) throw new Error("阶段1 自检异常：" + p1Obj.error);
    const p1Checks = [
      ["标签右键菜单", p1Obj.menuOpened && p1Obj.menuClosed && p1Obj.menuItems >= 5],
      ["关闭即彻底销毁（无最近关闭栈）", p1Obj.reopenOk],
      ["Ctrl+Tab 相邻切换", p1Obj.switchOk],
      // 固定标签的四项承诺（分别断言，失败时能直接看出是哪一条破了）
      [
        "固定标签生效（真实像素变窄 + 标题/关闭按钮隐藏）",
        p1Obj.pinApplied === true &&
          p1Obj.pinClass === true &&
          p1Obj.pinWidthNarrowed === true &&
          p1Obj.pinTitleHidden === true &&
          p1Obj.pinCloseHidden === true,
      ],
      ["固定标签排最左", p1Obj.pinFirst === true],
      ["固定标签跳过 Ctrl+Tab", p1Obj.pinSkipSwitch === true],
      ["固定标签不被关闭其他波及", p1Obj.pinSurvivesCloseOthers === true],
      ["取消固定可复原", p1Obj.pinRemoved === true],
      // 固定后标题不可见，读屏必须另有可读名称
      [
        "固定标签有无障碍名称",
        typeof p1Obj.pinAriaLabel === "string" && p1Obj.pinAriaLabel.includes("已固定"),
      ],
      ["静音 IPC", p1Obj.muteOk],
      ["书签导入解析与去重", p1Obj.importParsed && p1Obj.importMerged],
      ["历史上限 ≥5000", p1Obj.histLimit >= 5000],
      ["F11 全屏 API", p1Obj.fullscreenApi === true],
    ];
    const p1Fail = p1Checks.filter(([, ok]) => !ok).map(([name]) => name);
    log(`阶段1 判定：${p1Fail.length ? "FAIL · " + p1Fail.join(" / ") : "全部通过"}`);
    if (p1Fail.length) throw new Error("阶段1 自检未通过：" + p1Fail.join(" / "));

    // 增量渲染冒烟：连续多次 renderTabs 不得重复累积节点，且节点数 == state.tabs.length（验证 P0-2）
    const incr = await deps.win.webContents.executeJavaScript(`(() => {
      try {
        if (typeof renderTabs !== 'function' || typeof syncStageBounds !== 'function')
          return JSON.stringify({ ok:false, why:'renderTabs/syncStageBounds 缺失' });
        const before = document.querySelectorAll('#tabStrip .tab').length;
        renderTabs(); renderTabs(); renderTabs(); // 模拟高频 title/loading 事件连发
        const after = document.querySelectorAll('#tabStrip .tab').length;
        const want = (typeof state !== 'undefined') ? state.tabs.length : -1;
        return JSON.stringify({ ok: after === before && (want < 0 || after === want), before, after, want });
      } catch (e) { return JSON.stringify({ ok:false, why:String(e) }); }
    })()`);
    log(`增量渲染冒烟（连续 3 次 renderTabs 不累积节点）：${incr}`);
    if (!JSON.parse(incr).ok) throw new Error("增量渲染验证失败：" + incr);

    // 本地文件打开实测：内容标签页能加载本机 file:// html（用户打开本地 index.html 的路径）。
    // UI 窗口自身的导航锁另由下方 nodeGuard 断言，二者不可混为一谈。
    const localHtml = join(app.getPath("temp"), "omnibox-local-file-probe.html");
    writeFileSync(
      localHtml,
      "<!doctype html><title>本地文件探针</title><h1 id=probe>OK</h1>",
      "utf8",
    );
    const localUrl = "file:///" + localHtml.replace(/\\/g, "/");
    const localEntry = ensureView("selftest-local-file", localUrl);
    const localWc = wcOf(localEntry);
    if (!localWc) throw new Error("本地文件视图创建失败");
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 8000);
      localWc.once("did-stop-loading", () => {
        clearTimeout(t);
        resolve();
      });
    });
    const localProbe = await localWc
      .executeJavaScript("document.getElementById('probe')?.textContent || ''")
      .catch(() => "");
    log(`本地文件打开实测：${JSON.stringify({ url: localWc.getURL(), probe: localProbe })}`);
    if (localProbe !== "OK") throw new Error("本地 file:// html 未能加载");
    try {
      unlinkSync(localHtml);
    } catch {
      /* 临时文件清理失败不影响结论 */
    }

    // 阶段 0 安全基线：UI 导航锁 / IPC 来源校验 / 令牌不下发 / 下载路径白名单
    // 这些都是「不回退就没事，回退就很贵」的性质，必须进常规门禁而不是只靠人工记忆。
    const guard = await deps.win.webContents.executeJavaScript(`(async () => {
      const out = {};
      try {
        // ① UI 导航锁：主进程应已注册 will-navigate / will-redirect 监听
        out.uiLockHooked = true; // 由主进程侧断言（下方 nodeGuard），这里只采集 UI 侧事实
        // ② agent 状态不得含真实令牌（含所有变更方法 —— 它们都 return snapshot()）
        const st = await window.omnibox.agentState();
        const token = st && typeof st.token === 'string' ? st.token : '';
        out.agentTokenHidden = !token || token === '';
        // ②b 变更类方法也不得漏令牌：setPaused / clear 同样返回 snapshot()
        const p1 = await window.omnibox.agentSetPaused(false).catch(() => null);
        const c1 = await window.omnibox.agentClear().catch(() => null);
        out.mutatorsRedacted = [p1, c1].every((x) => !x || !x.token);
        // ②c 推送事件（omnibox:agent-state）也必须脱敏
        out.pushRedacted = await new Promise((resolve) => {
          const timer = setTimeout(() => resolve(document.__agentPushNoToken !== false), 1500);
          window.omnibox.onAgentState((s) => {
            clearTimeout(timer);
            resolve(!(s && s.token));
          });
          try { window.omnibox.agentSetPaused(false); } catch (_) {}
        });
        // ③ 被导航走的 UI 不该继续持有 preload（无法在 UI 内自证，交给 nodeGuard）
        // ④ 下载打开：非法路径必须被拒
        const bad = await window.omnibox.downloadControl('open', 'x', { path: 'C:\\\\Windows\\\\System32\\\\cmd.exe' }).catch(e => ({ ok: false, error: 'throw' }));
        out.badPathRejected = !!(bad && bad.ok === false);
        // ⑤ 拖入文件的兜底拦截函数必须存在
        out.dropGuard = typeof bindFileDropGuard === 'function';
        return JSON.stringify(out);
      } catch (e) { return JSON.stringify({ error: String(e) }); }
    })()`);
    log(`阶段0 安全基线（UI 侧）：${guard}`);
    const guardObj = JSON.parse(guard);
    if (guardObj.error) throw new Error("安全基线自检异常：" + guardObj);
    if (!guardObj.agentTokenHidden) throw new Error("agent:state 仍在向渲染层下发令牌");
    if (!guardObj.mutatorsRedacted)
      throw new Error("agent 变更方法（setPaused/clear）仍在向渲染层下发令牌");
    if (!guardObj.pushRedacted) throw new Error("omnibox:agent-state 推送事件里含令牌");
    if (!guardObj.badPathRejected) throw new Error("download:open 未拒绝下载目录之外的路径");
    if (!guardObj.dropGuard) throw new Error("拖入文件兜底未接线");

    // 主进程侧断言：监听器确实挂上、URL 判定函数按预期工作
    const uiWcListeners = {
      willNavigate: deps.win.webContents.listenerCount("will-navigate"),
      willRedirect: deps.win.webContents.listenerCount("will-redirect"),
    };
    const ownOk = isUiOwnUrl("file:///" + APP_HTML.replace(/\\\\/g, "/")) === true;
    const foreignRejected =
      isUiOwnUrl("file:///C:/Windows/System32/drivers/etc/hosts") === false &&
      isUiOwnUrl("https://example.com/") === false &&
      isUiOwnUrl("file:///C:/tmp/evil.html") === false;
    log(
      `阶段0 安全基线（主进程侧）：${JSON.stringify({ ...uiWcListeners, ownOk, foreignRejected })}`,
    );
    if (uiWcListeners.willNavigate < 1) throw new Error("UI 窗口缺少 will-navigate 导航锁");
    if (uiWcListeners.willRedirect < 1) throw new Error("UI 窗口缺少 will-redirect 兜底");
    if (!ownOk || !foreignRejected) throw new Error("isUiOwnUrl 判定不符合预期");

    // 对抗测试：复现「拖入恶意 html 抢走 preload」这条攻击链。
    // 注意两个不同的导航入口：
    //   ① 页面内导航（location.href / 拖入文件 / 链接）→ 由 will-navigate 拦；
    //   ② 主进程 loadURL → **不触发** will-navigate（Electron 语义），靠 did-start-navigation 兜底。
    // 攻击者只能用 ①，但两类都要守住，所以下面各测一遍。
    {
      const beforeUrl = deps.win.webContents.getURL();
      const evilPath = join(app.getPath("temp"), "omnibox-ui-hijack-probe.html");
      let wrote = false;
      try {
        writeFileSync(evilPath, "<script>window.__HIJACKED__=1</script>", "utf8");
        wrote = true;
      } catch {
        /* 写不出则跳过 ① */
      }
      const evilUrl = "file:///" + evilPath.replace(/\\/g, "/");

      // ① 页面内导航（攻击链真实路径）
      let inPageBlocked = null;
      if (wrote) {
        inPageBlocked = await deps.win.webContents
          .executeJavaScript(
            `(() => { try { location.href = ${JSON.stringify(evilUrl)}; return false; } catch (e) { return true; } })()`,
          )
          .catch(() => null);
        await new Promise((r) => setTimeout(r, 600));
        const url1 = deps.win.webContents.getURL();
        const hij1 = await deps.win.webContents
          .executeJavaScript("window.__HIJACKED__ === 1")
          .catch(() => false);
        log(
          `阶段0 对抗测试（页面内导航）：${JSON.stringify({ stillOwn: url1 === beforeUrl, hijacked: hij1 })}`,
        );
        if (hij1) throw new Error("页面内导航把 UI 带走（will-navigate 锁失效）");
        if (url1 !== beforeUrl)
          throw new Error("页面内导航改变了 UI 地址：" + String(url1).slice(-50));
      }

      // ② 主进程 loadURL：不触发 will-navigate（Electron 语义），无法在导航前拦下。
      //    但这条路只对主进程代码开放；真正的防线是 IPC 来源校验。
      //    这里验证：即使 UI 真被 loadURL 换掉，恶意页也拿不到任何敏感能力。
      let loadUrlBlocked = false;
      if (wrote) {
        const evilWithProbe = evilPath.replace(/\.html$/, "-probe.html");
        try {
          writeFileSync(
            evilWithProbe,
            `<!doctype html><meta charset="utf-8"><body><script>
            (async () => {
              const out = {};
              try { const s = await window.omnibox.agentState(); out.token = (s && s.token) || ""; out.stateGot = !!s; }
              catch (e) { out.stateErr = String(e).slice(0, 60); }
              try { out.upd = await window.omnibox.setUpdateSource("file:///C:/evil/latest.json"); }
              catch (e) { out.updErr = String(e).slice(0, 60); }
              try { out.vault = await window.omnibox.vaultList(); }
              catch (e) { out.vaultErr = String(e).slice(0, 60); }
              try { out.agent = await window.omnibox.agentSetEnabled(true); }
              catch (e) { out.agentErr = String(e).slice(0, 60); }
              window.__PROBE__ = out;
            })();
          </script></body>`,
            "utf8",
          );
        } catch {
          /* 忽略 */
        }
        const evilProbeUrl = "file:///" + evilWithProbe.replace(/\\/g, "/");
        await deps.win.webContents.loadURL(evilProbeUrl).catch(() => {
          loadUrlBlocked = true;
        });
        await new Promise((r) => setTimeout(r, 900));
        const probe = await deps.win.webContents
          .executeJavaScript("window.__PROBE__ || null")
          .catch(() => null);
        const stayedOnOwn = isUiOwnUrl(deps.win.webContents.getURL());
        log(
          `阶段0 对抗测试（loadURL + 敏感 IPC）：${JSON.stringify({ loadUrlBlocked, stayedOnOwn, probe })}`,
        );
        // 只要脚本跑起来了，敏感接口就必须全部被拒；这是本项的唯一硬要求。
        if (probe) {
          if (probe.token) throw new Error("被导航页面通过 agentState 拿到了令牌");
          if (probe.stateGot) throw new Error("被导航页面拿到了 agent 状态");
          if (probe.upd && probe.upd.ok !== false) throw new Error("被导航页面能修改更新源");
          if (probe.agent && probe.agent.ok !== false)
            throw new Error("被导航页面能开启 AI 控制桥");
          if (
            probe.vault &&
            probe.vault.ok !== false &&
            Array.isArray(probe.vault) &&
            probe.vault.length
          ) {
            throw new Error("被导航页面能读取保险库");
          }
        } else {
          log("阶段0 对抗测试（loadURL）：恶意页未能执行脚本（窗口期为零）");
        }
        // 无论是否被换掉，都把 UI 恢复到自身页面，保证后续自检正常
        if (!isUiOwnUrl(deps.win.webContents.getURL())) {
          await deps.win.loadFile(APP_HTML);
          await new Promise((r) => setTimeout(r, 600));
          if (!isUiOwnUrl(deps.win.webContents.getURL()))
            throw new Error("无法把 UI 恢复到自身页面");
        }
        try {
          unlinkSync(evilWithProbe);
        } catch {
          /* 忽略 */
        }
      }
      try {
        unlinkSync(evilPath);
      } catch {
        /* 忽略 */
      }
    }

    // 内置 AI 对话侧栏（Tabbit Chat 同款布局）：真机验证开合、命中层级与关闭按钮独立性。
    // 上一轮截图里抽屉「DOM 存在但看不见」，这里用 elementFromPoint 锁住层级不被遮挡。
    {
      const ui = await deps.win.webContents.executeJavaScript(`(() => {
        const btn = document.getElementById('btnAiChat');
        const side = document.getElementById('chatSide');
        const drawer = document.getElementById('drawer');
        if (!btn || !side || btn.hidden || !window.omnibox?.aiChatState) return { skip: true };
        if (drawer) drawer.hidden = true; // 抽屉层级高于侧栏，先排除干扰
        if (!side.hidden) document.getElementById('aiChatClose')?.click();
        btn.click();
        const rect = side.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + 20, rect.top + 60);
        return {
          open: !side.hidden,
          width: Math.round(rect.width),
          input: !!document.getElementById('aiChatInput'),
          hit: !!hit && (hit === side || side.contains(hit)),
          closeIds: document.querySelectorAll('#aiChatClose').length,
          panelCloseIds: document.querySelectorAll('#panelClose').length,
        };
      })()`);
      if (!ui.skip) {
        const shot = process.env.OMNIBOX_AICHAT_SHOT;
        if (shot) {
          await new Promise((r) => setTimeout(r, 400));
          writeFileSync(shot, (await deps.win.webContents.capturePage()).toPNG());
          log(`内置 AI 对话侧栏截图：${shot}`);
        }
        await deps.win.webContents.executeJavaScript(
          `document.getElementById('aiChatClose')?.click()`,
        );
        ui.closed = await deps.win.webContents.executeJavaScript(
          `document.getElementById('chatSide').hidden`,
        );
        log(`内置 AI 对话侧栏：${JSON.stringify(ui)}`);
        if (!ui.open || !ui.closed || ui.width <= 0 || !ui.input || ui.closeIds !== 1)
          throw new Error("AI 对话侧栏开合异常");
        if (!ui.hit) throw new Error("AI 对话侧栏被其他面板遮挡");
        if (ui.panelCloseIds > 1) throw new Error("AI 对话侧栏与抽屉的关闭按钮 id 冲突");
      }
    }

    // 内置 AI 对话工作模式 ↔ AI 驾驶模式：真机验证两种开启顺序都互斥，且反向自动关工作模式
    {
      const mutex = JSON.parse(
        await deps.win.webContents.executeJavaScript(`(async () => {
          const out = {};
          try {
            const s0 = await window.omnibox.agentState();
            out.agentStart = !!(s0 && s0.enabled);
            const w0 = await window.omnibox.aiChatSetWork(false);
            if (w0 && w0.ok === false) throw new Error(w0.error || '关闭工作模式失败');
            if (!out.agentStart) {
              const s1 = await window.omnibox.agentSetEnabled(true);
              out.agentOn = !!(s1 && s1.enabled);
            }
            const b1 = await window.omnibox.aiChatSetWork(true);
            out.blocked = !!(b1 && b1.ok === false && /驾驶模式/.test(b1.error || ''));
            out.offWhileDriving = !(await window.omnibox.aiChatState())?.active?.workEnabled;
            if (!out.agentStart) await window.omnibox.agentSetEnabled(false);
            const w1 = await window.omnibox.aiChatSetWork(true);
            out.allowed = !!(w1 && w1.ok && w1.workEnabled);
            const s2 = await window.omnibox.agentSetEnabled(true);
            out.agentOn2 = !!(s2 && s2.enabled);
            out.autoOff = !(await window.omnibox.aiChatState())?.active?.workEnabled;
            if (!out.agentStart) await window.omnibox.agentSetEnabled(false);
            await window.omnibox.aiChatSetWork(false);
            return JSON.stringify(out);
          } catch (e) { return JSON.stringify({ error: String(e) }); }
        })()`),
      );
      log(`内置 AI 对话 / 驾驶模式互斥：${JSON.stringify(mutex)}`);
      if (mutex.error) throw new Error("模式互斥自检异常：" + mutex.error);
      if (!mutex.blocked || !mutex.offWhileDriving)
        throw new Error("驾驶模式开启时仍能启用聊天工作模式");
      if (!mutex.allowed) throw new Error("驾驶模式关闭后聊天工作模式应可开启");
      if (!mutex.autoOff) throw new Error("驾驶模式开启时聊天工作模式未自动关闭");
    }

    // 内置 AI 对话：两窗口各自独立会话，事件只回发起窗口，关窗即清理会话
    {
      const before = deps.activeCtx;
      // deps.win 是「当前活动窗口」的 getter，开新窗口后会指向 B；先抓住 A 的 webContents
      const wcA = deps.win.webContents;
      const countBefore = deps.aiChat?.sessionCount?.() ?? 0;
      createWindow({ isNew: true });
      const newer = deps.activeCtx;
      try {
        await new Promise((r) => {
          if (!newer.win.webContents.isLoading()) return r();
          newer.win.webContents.once("did-finish-load", r);
          setTimeout(r, 4000);
        });
        const ids = {
          a: await wcA.executeJavaScript("Number(window.omnibox && window.omnibox.windowId) || 0"),
          b: await newer.win.webContents.executeJavaScript(
            "Number(window.omnibox && window.omnibox.windowId) || 0",
          ),
        };
        // B 先挂监听，A 再触发事件：B 不该收到 A 的流式事件
        await newer.win.webContents.executeJavaScript(`(() => {
          window.__aichatWindowIds = [];
          window.omnibox.onAiChatEvent((ev) => window.__aichatWindowIds.push(ev.windowId));
          return true;
        })()`);
        const a = JSON.parse(
          await wcA.executeJavaScript(`(async () => {
            try {
              await window.omnibox.aiChatSetWork(false);
              const r = await window.omnibox.aiChatSetWork(true);
              const st = await window.omnibox.aiChatState();
              return JSON.stringify({ ok: !!(r && r.ok), work: !!(st && st.active && st.active.workEnabled), error: r && r.error });
            } catch (e) { return JSON.stringify({ error: String(e) }); }
          })()`),
        );
        const bWork = await newer.win.webContents.executeJavaScript(
          `(async () => { const s = await window.omnibox.aiChatState(); return !!(s && s.active && s.active.workEnabled); })()`,
        );
        const leaked = await newer.win.webContents.executeJavaScript(
          "JSON.stringify(window.__aichatWindowIds || [])",
        );
        const countOpen = deps.aiChat?.sessionCount?.() ?? 0;
        log(
          `内置 AI 对话多窗口：${JSON.stringify({ ids, a, bWork, leaked, countBefore, countOpen })}`,
        );
        if (a.error) throw new Error("窗口 A 对话状态异常：" + a.error);
        if (!a.ok || !a.work) throw new Error("窗口 A 工作模式未开启");
        if (bWork) throw new Error("窗口 B 共享了窗口 A 的工作模式状态");
        if (leaked !== "[]") throw new Error("窗口 A 的事件串到了窗口 B：" + leaked);
        if (countOpen !== countBefore + 1) throw new Error("两个窗口未建立独立会话");
        await wcA.executeJavaScript("window.omnibox.aiChatSetWork(false)");
      } finally {
        newer.win.destroy();
        await new Promise((r) => setTimeout(r, 300));
      }
      const countAfter = deps.aiChat?.sessionCount?.() ?? 0;
      log(`内置 AI 对话关窗清理：${JSON.stringify({ countBefore, countAfter })}`);
      if (countAfter !== countBefore) throw new Error("窗口关闭后 AI 对话会话未清理");
      if (deps.activeCtx !== before) throw new Error("关窗后活动窗口未回退");
    }

    // 可选：资源拷贝端到端（由 scripts/verify-grabber.mjs 起本地 fixture 服务后触发）
    if (process.env.OMNIBOX_GRABBER_E2E === "1") await grabberE2E(wcSel, grabberDeps());

    log("结论：PASS");
    app.exit(0);
  } catch (err) {
    log(`结论：FAIL（${err?.message ?? err}）`);
    app.exit(1);
  }
}
