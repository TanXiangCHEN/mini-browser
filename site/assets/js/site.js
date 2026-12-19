/* Mini Browser 宣传页交互 · 零依赖 · 不联网 */
(function () {
  'use strict';

  var root = document.documentElement;
  var body = document.body;
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var $ = function (sel, ctx) {
    return (ctx || document).querySelector(sel);
  };
  var $$ = function (sel, ctx) {
    return Array.prototype.slice.call((ctx || document).querySelectorAll(sel));
  };

  /* ------------------------------------------------------------------ */
  /* 1. 版本 / 安装包 / 哈希（由 build-site 生成，避免网页与包漂移）      */
  /* ------------------------------------------------------------------ */
  (function hydrateEvidence() {
    var ev = window.MB_EVIDENCE;
    if (!ev) return;
    $$('[data-evidence="version"]').forEach(function (el) {
      el.textContent = ev.version;
    });
    $$('[data-evidence="size"]').forEach(function (el) {
      el.textContent = ev.installer.sizeText;
    });
    $$('[data-evidence="sha256"]').forEach(function (el) {
      el.textContent = ev.installer.sha256;
    });
    var link = $('#downloadLink');
    if (link && ev.installer && ev.installer.href) {
      link.setAttribute('href', ev.installer.href);
      link.setAttribute('download', ev.installer.file);
    }
    var certutil = $('#certutilCmd');
    if (certutil && ev.installer && ev.installer.file) {
      certutil.textContent = 'certutil -hashfile ' + ev.installer.file + ' SHA256';
    }
    var ld = $('#ldJson');
    if (ld) {
      try {
        var data = JSON.parse(ld.textContent);
        data.softwareVersion = ev.version;
        if (ev.installer) {
          data.fileSize = ev.installer.sizeText;
          data.downloadUrl = ev.installer.href;
          data.sha256 = ev.installer.sha256;
        }
        ld.textContent = '\n' + JSON.stringify(data, null, 2) + '\n';
      } catch (_) {}
    }
  })();

  /* ------------------------------------------------------------------ */
  /* 2. 浅色 / 深色主题（与主页共用 data-theme 约定，彩带自动跟随）      */
  /* ------------------------------------------------------------------ */
  (function initTheme() {
    var KEY = 'mb-site-theme.v1';
    var btn = $('#themeToggle');
    var meta = document.querySelector('meta[name="theme-color"]');
    var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    var saved = '';
    try {
      saved = localStorage.getItem(KEY) || '';
    } catch (_) {}
    /* 没有手动选过时跟随系统明暗；点过切换按钮后以用户选择为准 */
    var initial = saved === 'dark' || saved === 'light' ? saved : mq && mq.matches ? 'dark' : 'light';
    apply(initial);

    function apply(theme) {
      root.setAttribute('data-theme', theme);
      if (meta) meta.setAttribute('content', theme === 'dark' ? '#15130f' : '#f4f1ea');
      if (btn) {
        btn.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
        btn.setAttribute('aria-label', theme === 'dark' ? '切换到浅色主题' : '切换到深色主题');
      }
    }

    if (btn) {
      btn.addEventListener('click', function () {
        var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
        apply(next);
        try {
          localStorage.setItem(KEY, next);
        } catch (_) {}
      });
    }

    if (mq) {
      var onSystemChange = function () {
        var cur = '';
        try {
          cur = localStorage.getItem(KEY) || '';
        } catch (_) {}
        if (cur === 'dark' || cur === 'light') return;
        apply(mq.matches ? 'dark' : 'light');
      };
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onSystemChange);
      else if (typeof mq.addListener === 'function') mq.addListener(onSystemChange);
    }
  })();

  /* ------------------------------------------------------------------ */
  /* 3. 首屏彩带：离开视口即停帧，回来再续；不空转                       */
  /* ------------------------------------------------------------------ */
  (function initRibbonLifecycle() {
    var hero = $('#startPage');
    var liquid = window.__liquid;
    var hint = $('#lbHint');
    /* 首屏提示 6 秒后淡出一次，不循环；用户拨动彩带时 liquid-start 也会提前收起 */
    if (hint && !reduceMotion) {
      setTimeout(function () {
        hint.classList.add('is-off');
      }, 6000);
    }
    if (!hero || !liquid) return;
    if (!('IntersectionObserver' in window)) return;
    var visible = true;
    var io = new IntersectionObserver(
      function (entries) {
        var entry = entries[0];
        var nowVisible = entry.isIntersecting && entry.intersectionRatio > 0.04;
        if (nowVisible === visible) return;
        visible = nowVisible;
        if (nowVisible) {
          if (typeof liquid.resume === 'function') liquid.resume();
        } else if (typeof liquid.stop === 'function') {
          liquid.stop();
        }
      },
      { threshold: [0, 0.04, 0.2] }
    );
    io.observe(hero);
  })();

  /* ------------------------------------------------------------------ */
  /* 4. 滚动：四色细线进度 + 当前章节 + 顶栏高亮                         */
  /* ------------------------------------------------------------------ */
  (function initScrollThread() {
    var sections = $$('[data-section]');
    var navLinks = $$('.navpill a[data-nav]');
    var dirLinks = $$('.dirmenu a[data-dir-link]');
    var threadLabel = $('#threadLabel');
    var mobar = $('#mobar');
    var mobarNum = $('#mobarNum');
    var mobarLabel = $('#mobarLabel');
    var hero = $('#startPage');
    var control = $('#control');
    var ghost = control ? $('.ai-ghost', control) : null;
    var lastMobar = null;
    var lastHeroP = null;
    var lastAiP = null;
    var ticking = false;

    function update() {
      ticking = false;
      var doc = document.documentElement;
      var max = Math.max(1, doc.scrollHeight - window.innerHeight);
      var y = window.scrollY || window.pageYOffset || 0;
      var heroH = hero ? hero.offsetHeight : 0;
      /* 细线进度从首屏底部起算：进入 02 章时正好为 0，页底为 100% */
      var start = Math.max(1, heroH);
      var progress = Math.max(0, Math.min(1, (y - start) / Math.max(1, max - start)));
      doc.style.setProperty('--thread-progress', (progress * 100).toFixed(2) + '%');
      body.classList.toggle('is-scrolled', y > 48);

      /* P1-2：首屏收束（彩带缩放淡出、标题上移）+ 04 章 HANDS 视差；只写 CSS 变量 */
      var motion = reduceMotion || doc.getAttribute('data-motion') === 'off';
      if (motion) {
        if (lastHeroP !== 0) {
          doc.style.setProperty('--hero-p', '0');
          lastHeroP = 0;
        }
        if (ghost && lastAiP !== 0) {
          ghost.style.setProperty('--ai-parallax', '0px');
          lastAiP = 0;
        }
      } else {
        var hp = Math.max(0, Math.min(1, y / Math.max(1, heroH)));
        hp = Math.round(hp * 1000) / 1000;
        if (hp !== lastHeroP) {
          doc.style.setProperty('--hero-p', String(hp));
          lastHeroP = hp;
        }
        if (ghost && control) {
          var rect = control.getBoundingClientRect();
          var vh = window.innerHeight || 1;
          var t = (vh - rect.top) / (vh + Math.max(1, rect.height));
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          var off = Math.round((t - 0.5) * 32 * 10) / 10;
          if (off !== lastAiP) {
            ghost.style.setProperty('--ai-parallax', off + 'px');
            lastAiP = off;
          }
        }
      }

      var probe = window.innerHeight * 0.42;
      var current = sections[0];
      for (var i = 0; i < sections.length; i++) {
        var top = sections[i].getBoundingClientRect().top;
        if (top <= probe) current = sections[i];
      }
      var num = current ? current.getAttribute('data-section') : '00';
      var label = current ? current.getAttribute('data-label') : '首页';
      body.setAttribute('data-active-section', num);
      if (threadLabel) threadLabel.textContent = num + ' — ' + label;
      navLinks.forEach(function (a) {
        a.classList.toggle('is-active', a.getAttribute('data-nav') === num);
      });
      dirLinks.forEach(function (a) {
        a.classList.toggle('is-active', a.getAttribute('data-dir-link') === num);
      });
      if (mobar) {
        var show = y > window.innerHeight * 0.62 && num !== '08';
        if (show !== lastMobar) {
          mobar.hidden = !show;
          lastMobar = show;
        }
        if (mobarNum) mobarNum.textContent = num;
        if (mobarLabel) mobarLabel.textContent = label;
      }
    }

    function onScroll() {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(update);
    }

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    update();
  })();

  /* ------------------------------------------------------------------ */
  /* 5. 入场：滚动到视口再加 .in（尊重 reduced-motion）                  */
  /* ------------------------------------------------------------------ */
  (function initReveal() {
    var items = $$('[data-reveal]');
    if (!items.length) return;
    if (reduceMotion || !('IntersectionObserver' in window)) {
      items.forEach(function (el) {
        el.classList.add('in');
      });
      return;
    }
    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add('in');
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: '0px 0px -7% 0px' }
    );
    items.forEach(function (el) {
      io.observe(el);
    });
  })();

  /* ------------------------------------------------------------------ */
  /* 6. 地址栏实时演示：调用站内同一份 parseQuery 内核                   */
  /* ------------------------------------------------------------------ */
  (function initOmnibox() {
    var input = $('#intentInput');
    var panel = $('#intentPanel');
    if (!input || !panel) return;
    var verbEl = $('#intentVerb');
    var actionEl = $('#intentAction');
    var noteEl = $('#intentNote');
    var engineState = $('#engineState');
    var scoreEls = $$('.score', panel);
    var chips = $$('.chip[data-q]');
    var enginePromise = null;
    var engineReady = false;
    var pending = false;
    var timer = 0;

    var config = {
      enableCalculator: true,
      intranetNames: new Set(),
      brandSet: new Set(['douban', 'github', 'baidu', 'bilibili', 'zhihu', 'weibo', 'bing', 'google']),
    };

    function loadEngine() {
      if (engineReady) return Promise.resolve(true);
      if (enginePromise) return enginePromise;
      if (engineState) engineState.textContent = '内核加载中';
      enginePromise = new Promise(function (resolve) {
        var s = document.createElement('script');
        s.src = 'assets/js/omnibox-engine.js';
        s.async = true;
        s.onload = function () {
          engineReady = !!(window.MiniQuery && typeof window.MiniQuery.parseQuery === 'function');
          if (engineState) {
            engineState.textContent = engineReady ? '内核就绪 · 本地' : '内核不可用';
            engineState.classList.toggle('is-ready', engineReady);
          }
          resolve(engineReady);
        };
        s.onerror = function () {
          if (engineState) engineState.textContent = '内核加载失败';
          resolve(false);
        };
        document.head.appendChild(s);
      });
      return enginePromise;
    }

    /* 与 app.js V1b classifyHomeInput 同口径的保守启发式 */
    function classifyAiKind(s) {
      if (/^(https?:\/\/|file:|about:|data:|view-source:)/i.test(s)) return null;
      if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/.*)?$/i.test(s)) return null;
      if (/^localhost(:\d+)?(\/.*)?$/i.test(s) || /^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/.*)?$/.test(s)) return null;
      if (/[？?]\s*$/.test(s) || /(什么|为什么|怎么|如何|哪|谁|是否|多少|吗|呢)\s*[？?？。]?\s*$/.test(s)) return 'ask';
      if (/^(what|why|how|who|when|where|which|can|is|are|does|do)\b/i.test(s)) return 'ask';
      if (/^(总结|生成|写|帮我|请|分析|对比|比较|翻译|整理|润色|改写|提炼|归纳|继续|检查|优化)/.test(s)) return 'task';
      return null;
    }

    function setScores(intents, topKey) {
      scoreEls.forEach(function (row) {
        var k = row.getAttribute('data-intent');
        var v = intents && typeof intents[k] === 'number' ? intents[k] : 0;
        var bar = $('.score__bar i', row);
        var val = $('.score__v', row);
        if (bar) bar.style.width = Math.max(0, Math.min(1, v)) * 100 + '%';
        if (val) val.textContent = v.toFixed(2);
        row.classList.toggle('is-top', v > 0 && k === topKey);
      });
    }

    function resetPanel() {
      verbEl.textContent = '等待输入';
      actionEl.textContent = '在地址栏输入，或点左侧示例';
      noteEl.textContent = '判定只在本机完成；不发送任何数据，也不伪造 AI 回答。';
      setScores(null, '');
    }

    function render(raw) {
      var s = String(raw || '').trim();
      chips.forEach(function (c) {
        c.classList.toggle('is-on', c.getAttribute('data-q') === s);
      });
      if (!s) {
        resetPanel();
        return;
      }
      if (!engineReady) {
        pending = true;
        verbEl.textContent = '本地内核加载中';
        actionEl.textContent = '马上就好';
        noteEl.textContent = '正在加载与首页同一份 parseQuery 内核（仅本地脚本，不联网）。';
        loadEngine().then(function (ok) {
          if (pending) {
            pending = false;
            render(input.value);
          }
          if (!ok) {
            verbEl.textContent = '内核未加载';
            actionEl.textContent = '请刷新页面重试';
            noteEl.textContent = '演示依赖本地内核脚本；页面其余内容不受影响。';
          }
        });
        return;
      }

      var r;
      try {
        r = window.MiniQuery.parseQuery({ raw: s, now: 0, locale: 'zh-CN', config: config });
      } catch (_) {
        r = null;
      }
      if (!r || !r.intents) {
        verbEl.textContent = '暂时无法判定';
        actionEl.textContent = '请换一段输入试试';
        noteEl.textContent = '本地内核没有返回结果，未发起任何网络请求。';
        setScores(null, '');
        return;
      }

      var intents = r.intents;
      var keys = ['navigate', 'search', 'local', 'command', 'siteSearch'];
      var topKey = 'search';
      for (var i = 0; i < keys.length; i++) {
        if ((intents[keys[i]] || 0) > (intents[topKey] || 0)) topKey = keys[i];
      }

      var dirs = r.directives || [];
      var isScholar = dirs.some(function (d) {
        return d && d.type === 'scholar';
      });

      var verb = '';
      var action = '';
      var note = '';

      if (isScholar) {
        verb = '学术研究';
        action = '进入研究入口，检索文献';
        note = '识别到 scholar / 论文: 前缀，走本地学术工作流；知网伴随只读你已打开的页面，不抓站、不绕反爬。';
      } else if (topKey === 'navigate') {
        verb = '打开网址';
        action = '直达 ' + ((r.signals && r.signals.hostAscii) || s);
        note = '识别为网址 / 域名 / 本地地址：跳过搜索，直接打开。';
      } else if (topKey === 'command') {
        verb = '地址栏命令';
        action = r.signals && r.signals.isMath ? '本地计算并返回结果' : '交给本地命令执行器';
        note =
          r.signals && r.signals.isMath
            ? '识别为算式：本地计算并返回结果，不发起搜索。'
            : '识别为地址栏命令或前缀指令，交给本地执行器处理。';
      } else if (topKey === 'siteSearch') {
        verb = '站内搜索';
        action = '在指定站点内搜索';
        note = '识别为站内搜索指令，保留站点范围，不把它当成普通关键词。';
      } else if (topKey === 'local') {
        verb = '本地结果';
        action = '优先匹配本地索引';
        note = '优先在本机索引中查找，再决定是否需要搜索网页。';
      } else {
        var aiKind = classifyAiKind(s);
        if (aiKind === 'ask') {
          verb = '问答';
          action = '交给 AI 助手，预填输入框';
          note = '按首页保守规则：问句交给 AI 助手。只预填、不自动发送，不消耗 token。';
        } else if (aiKind === 'task') {
          verb = '任务';
          action = '交给 AI 助手，预填输入框';
          note = '按首页保守规则：以任务动词开头，交给 AI 助手预填。真正执行前仍会过确认闸。';
        } else {
          verb = '搜索网页';
          action = '作为关键词搜索';
          note = '作为搜索词处理；默认不发起任何联网请求，用哪个搜索引擎由你决定。';
        }
      }

      verbEl.textContent = verb;
      actionEl.textContent = action;
      noteEl.textContent = note;
      setScores(intents, topKey);
    }

    function scheduleRender() {
      clearTimeout(timer);
      timer = setTimeout(function () {
        render(input.value);
      }, 70);
    }

    input.addEventListener('input', scheduleRender);
    input.addEventListener('focus', function () {
      if (!engineReady) loadEngine();
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(timer);
        render(input.value);
      }
    });

    chips.forEach(function (chip) {
      chip.addEventListener('click', function () {
        input.value = chip.getAttribute('data-q') || '';
        clearTimeout(timer);
        if (!engineReady) loadEngine();
        render(input.value);
        input.focus();
        try {
          input.setSelectionRange(input.value.length, input.value.length);
        } catch (_) {}
      });
    });

    /* 进入演示区附近再加载内核，首屏不为演示付流量 */
    var section = $('#omnibox');
    if (section && 'IntersectionObserver' in window) {
      var io = new IntersectionObserver(
        function (entries) {
          if (entries[0].isIntersecting) {
            loadEngine().then(function (ok) {
              if (ok && !input.value.trim()) {
                input.value = '怎么准备四级？';
                render(input.value);
              }
            });
            io.disconnect();
          }
        },
        { rootMargin: '360px 0px' }
      );
      io.observe(section);
    } else {
      loadEngine().then(function (ok) {
        if (ok && !input.value.trim()) {
          input.value = '怎么准备四级？';
          render(input.value);
        }
      });
    }
  })();

  /* ------------------------------------------------------------------ */
  /* 7. 受控 AI：确认闸流程演示                                          */
  /* ------------------------------------------------------------------ */
  (function initGate() {
    var gate = $('#gate');
    if (!gate) return;
    var tabs = $$('.gate__tab', gate);
    var card = $('#gateCard');
    var titleEl = $('#gateTitle');
    var modeLabel = $('#gateModeLabel');
    var actorEl = $('#gateActor');
    var targetEl = $('#gateTarget');
    var actionEl = $('#gateAction');
    var riskEl = $('#gateRisk');
    var resultEl = $('#gateResult');
    var badgeEl = $('#gateResultBadge');
    var textEl = $('#gateResultText');
    var replayBtn = $('#gateReplay');
    var logEl = $('#gateLog');
    var actBtns = $$('[data-gate-act]', gate);
    var current = 'work';
    var decided = false;

    var SCENARIOS = {
      work: {
        modeLabel: '内置 AI 助手',
        title: '请求提交当前页面的表单',
        actor: '内置 AI 助手',
        target: '当前标签页 · 表单',
        action: '点击「提交」',
        risk: '写操作 · 会向网站发送数据',
        steps: ['读取当前页：找到表单与「提交」按钮', '在对话流里显示计划：填写并提交', '暂停，等待你确认'],
      },
      drive: {
        modeLabel: '外部 AI · 本机回环桥',
        title: '请求把这篇论文存进文献库',
        actor: '外部 AI（经 127.0.0.1 本机桥）',
        target: '文献库 · 新增 1 条',
        action: '写入本地文献库',
        risk: '写操作 · 修改本地数据',
        steps: ['外部 AI 经 127.0.0.1 回环桥发来动作', '动作实时翻成中文并显示在时间线', '写操作进入待确认，AI 不能自行确认'],
      },
    };

    var RESULTS = {
      approve: {
        tone: 'ok',
        badge: '已确认 · 演示',
        text: '演示：已批准本次写入。真实产品中会执行这一步并记入本机审计（只记归因，不记正文）。',
        step: '已确认，继续执行（演示）',
      },
      reject: {
        tone: 'warn',
        badge: '已拒绝 · 演示',
        text: '演示：动作被拒绝，未写入任何数据。AI 可以继续说明，但不能绕过确认闸。',
        step: '已拒绝，动作停止（演示）',
      },
      takeover: {
        tone: 'warm',
        badge: '已接管 · 演示',
        text: '演示：AI 后续动作被拦截，需要你在面板里交还控制权才会继续。',
        step: '已接管，AI 后续动作被拦截（演示）',
      },
    };

    function paintLog(steps, doneCount, nowIndex, lastText) {
      logEl.innerHTML = '';
      steps.forEach(function (text, i) {
        var li = document.createElement('li');
        li.textContent = i === steps.length - 1 && lastText ? lastText : text;
        if (lastText && i === steps.length - 1) {
          li.className = 'is-ok';
        } else if (i < doneCount) {
          li.className = 'is-done';
        } else if (i === nowIndex) {
          li.className = 'is-now';
        }
        logEl.appendChild(li);
      });
    }

    function reset(mode) {
      current = mode;
      decided = false;
      var sc = SCENARIOS[mode];
      gate.setAttribute('data-mode', mode);
      tabs.forEach(function (t) {
        var on = t.getAttribute('data-gate-mode') === mode;
        t.classList.toggle('is-on', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
        t.tabIndex = on ? 0 : -1;
        if (on && card && t.id) card.setAttribute('aria-labelledby', t.id);
      });
      titleEl.textContent = sc.title;
      modeLabel.textContent = sc.modeLabel;
      actorEl.textContent = sc.actor;
      targetEl.textContent = sc.target;
      actionEl.textContent = sc.action;
      riskEl.textContent = sc.risk;
      actBtns.forEach(function (b) {
        b.disabled = false;
      });
      resultEl.setAttribute('data-tone', 'idle');
      badgeEl.textContent = '等待你的决定';
      textEl.textContent = '在你点下按钮之前，AI 会停在这里，不会继续执行。';
      replayBtn.hidden = true;
      paintLog(sc.steps, 2, 2, '');
    }

    function decide(act) {
      if (decided) return;
      var res = RESULTS[act];
      if (!res) return;
      decided = true;
      actBtns.forEach(function (b) {
        b.disabled = true;
      });
      resultEl.setAttribute('data-tone', res.tone);
      badgeEl.textContent = res.badge;
      textEl.textContent = res.text;
      replayBtn.hidden = false;
      var sc = SCENARIOS[current];
      paintLog(sc.steps, 2, -1, res.step);
    }

    tabs.forEach(function (t, idx) {
      t.addEventListener('click', function () {
        reset(t.getAttribute('data-gate-mode') || 'work');
      });
      t.addEventListener('keydown', function (e) {
        var next = -1;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (idx + 1) % tabs.length;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (idx - 1 + tabs.length) % tabs.length;
        if (e.key === 'Home') next = 0;
        if (e.key === 'End') next = tabs.length - 1;
        if (next > -1) {
          e.preventDefault();
          reset(tabs[next].getAttribute('data-gate-mode') || 'work');
          tabs[next].focus();
        }
      });
    });
    actBtns.forEach(function (b) {
      b.addEventListener('click', function () {
        decide(b.getAttribute('data-gate-act'));
      });
    });
    replayBtn.addEventListener('click', function () {
      reset(current);
    });

    reset('work');
  })();

  /* ------------------------------------------------------------------ */
  /* 8. 本地优先：断网开关                                               */
  /* ------------------------------------------------------------------ */
  (function initOffline() {
    var card = $('#offlineCard');
    var sw = $('#offlineSwitch');
    var state = $('#offlineState');
    if (!card || !sw) return;

    function apply(on) {
      card.setAttribute('data-offline', on ? 'true' : 'false');
      sw.setAttribute('aria-checked', on ? 'true' : 'false');
      sw.setAttribute('aria-label', on ? '切换到联网模式' : '切换到断网模式');
      if (state) state.textContent = on ? '当前：断网（演示）' : '当前：联网可用';
      $$('.offline-list li[data-net="online"] .offline-list__tag', card).forEach(function (tag) {
        tag.textContent = on ? '已暂停' : '联网才发生';
      });
    }

    sw.addEventListener('click', function () {
      apply(sw.getAttribute('aria-checked') !== 'true');
    });
    apply(false);
  })();

  /* ------------------------------------------------------------------ */
  /* 9. 主题画廊（真机镜头集：明暗变体 + 打开灯箱）                       */
  /* ------------------------------------------------------------------ */
  (function initGallery() {
    var tabs = $$('.gallery__tab[data-shot]');
    var imgs = $$('.gallery__img[data-shot-img]');
    var stage = $('#galleryStage');
    var caption = $('#galleryCaption');
    if (!tabs.length) return;

    /* 深色主题优先取同镜头的 dark 图，没有就回退 light */
    function syncThemeImages() {
      var dark = root.getAttribute('data-theme') === 'dark';
      imgs.forEach(function (img) {
        var light = img.getAttribute('data-src-light');
        var darkSrc = img.getAttribute('data-src-dark');
        var useDark = dark && !!darkSrc;
        var wantSrc = useDark ? darkSrc : light;
        if (wantSrc && img.getAttribute('src') !== wantSrc) img.setAttribute('src', wantSrc);
        var wantAlt = useDark ? img.getAttribute('data-alt-dark') : img.getAttribute('data-alt-light');
        if (wantAlt) img.setAttribute('alt', wantAlt);
      });
    }

    function captionFor(key) {
      for (var i = 0; i < tabs.length; i++) {
        if (tabs[i].getAttribute('data-shot') === key) {
          var b = $('.gallery__meta b', tabs[i]);
          var sub = $('.gallery__meta i', tabs[i]);
          return (b ? b.textContent : '') + (sub ? ' · ' + sub.textContent : '');
        }
      }
      return '';
    }

    function currentKey() {
      for (var i = 0; i < tabs.length; i++) {
        if (tabs[i].classList.contains('is-on')) return tabs[i].getAttribute('data-shot');
      }
      return tabs[0].getAttribute('data-shot');
    }

    function show(key, focus) {
      tabs.forEach(function (t) {
        var on = t.getAttribute('data-shot') === key;
        t.classList.toggle('is-on', on);
        t.setAttribute('aria-selected', on ? 'true' : 'false');
        t.tabIndex = on ? 0 : -1;
        if (on && focus) t.focus();
        if (on && stage && t.id) stage.setAttribute('aria-labelledby', t.id);
      });
      imgs.forEach(function (img) {
        img.classList.toggle('is-on', img.getAttribute('data-shot-img') === key);
      });
      if (caption) caption.textContent = captionFor(key);
    }

    tabs.forEach(function (t, idx) {
      t.tabIndex = t.classList.contains('is-on') ? 0 : -1;
      t.addEventListener('click', function () {
        show(t.getAttribute('data-shot'), false);
      });
      t.addEventListener('keydown', function (e) {
        var next = -1;
        if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
        if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = (idx - 1 + tabs.length) % tabs.length;
        if (e.key === 'Home') next = 0;
        if (e.key === 'End') next = tabs.length - 1;
        if (next > -1) {
          e.preventDefault();
          show(tabs[next].getAttribute('data-shot'), true);
        }
      });
    });

    syncThemeImages();
    if (window.MutationObserver) {
      var mo = new MutationObserver(syncThemeImages);
      mo.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    }

    /* 把全部镜头按当前主题整理成灯箱列表 */
    function openLightbox(trigger) {
      if (!window.MBLightbox) return;
      var key = currentKey();
      var items = [];
      var startIdx = 0;
      tabs.forEach(function (t) {
        var k = t.getAttribute('data-shot');
        var img = null;
        for (var i = 0; i < imgs.length; i++) {
          if (imgs[i].getAttribute('data-shot-img') === k) {
            img = imgs[i];
            break;
          }
        }
        if (!img) return;
        var b = $('.gallery__meta b', t);
        var sub = $('.gallery__meta i', t);
        if (k === key) startIdx = items.length;
        items.push({
          src: img.getAttribute('src'),
          alt: img.getAttribute('alt'),
          title: b ? b.textContent : '',
          caption: sub ? sub.textContent : '',
        });
      });
      if (items.length) window.MBLightbox.open(items, startIdx, trigger || stage);
    }

    if (stage) {
      stage.addEventListener('click', function (e) {
        if (e.target && e.target.closest && e.target.closest('#galleryZoom')) return;
        openLightbox(stage);
      });
      stage.addEventListener('keydown', function (e) {
        if ((e.key === 'Enter' || e.key === ' ') && e.target === stage) {
          e.preventDefault();
          openLightbox(stage);
        }
      });
    }
    var zoomBtn = $('#galleryZoom');
    if (zoomBtn) {
      zoomBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        openLightbox(zoomBtn);
      });
    }
  })();

  /* ------------------------------------------------------------------ */
  /* 9b. 镜头灯箱：90% 视口、2× 放大、←/→ 翻页、Esc 关闭、焦点圈闭      */
  /* ------------------------------------------------------------------ */
  (function initLightbox() {
    var box = $('#lightbox');
    if (!box) return;
    var stageEl = $('#lbStage');
    var img = $('#lbImg');
    var cap = $('#lbCap');
    var count = $('#lbCount');
    var titleEl = $('#lbTitle');
    var btnZoom = $('#lbZoom');
    var btnPrev = $('#lbPrev');
    var btnNext = $('#lbNext');
    var btnClose = $('#lbClose');
    var items = [];
    var idx = 0;
    var isOpen = false;
    var zoomed = false;
    var trigger = null;

    function setZoom(on) {
      zoomed = !!on;
      if (stageEl) stageEl.classList.toggle('is-zoom', zoomed);
      if (btnZoom) {
        btnZoom.setAttribute('aria-pressed', zoomed ? 'true' : 'false');
        btnZoom.textContent = zoomed ? '－ 1×' : '＋ 2×';
        btnZoom.setAttribute('aria-label', zoomed ? '还原到 1 倍' : '放大到 2 倍');
      }
      if (zoomed && stageEl) {
        stageEl.scrollLeft = Math.max(0, (stageEl.scrollWidth - stageEl.clientWidth) / 2);
        stageEl.scrollTop = Math.max(0, (stageEl.scrollHeight - stageEl.clientHeight) / 2);
      }
    }

    function render() {
      var it = items[idx];
      if (!it) return;
      if (img.getAttribute('src') !== it.src) img.setAttribute('src', it.src);
      img.setAttribute('alt', it.alt || '');
      if (titleEl) titleEl.textContent = it.title || '';
      if (cap) cap.textContent = it.caption || '';
      if (count) count.textContent = items.length > 1 ? idx + 1 + ' / ' + items.length : '1 / 1';
      var multi = items.length > 1;
      if (btnPrev) btnPrev.hidden = !multi;
      if (btnNext) btnNext.hidden = !multi;
      setZoom(false);
      if (stageEl) {
        stageEl.scrollTop = 0;
        stageEl.scrollLeft = 0;
      }
    }

    function go(delta) {
      if (items.length < 2) return;
      idx = (idx + delta + items.length) % items.length;
      render();
    }

    function focusables() {
      var list = [];
      [btnZoom, btnPrev, btnNext, btnClose, stageEl].forEach(function (el) {
        if (el && !el.hidden && !el.disabled) list.push(el);
      });
      return list;
    }

    function onKey(e) {
      if (!isOpen) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        go(-1);
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        go(1);
        return;
      }
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setZoom(!zoomed);
        return;
      }
      if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        setZoom(false);
        return;
      }
      if (e.key === 'Tab') {
        var f = focusables();
        if (!f.length) return;
        var first = f[0];
        var last = f[f.length - 1];
        var active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !box.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !box.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    }

    function open(list, start, triggerEl) {
      items = list || [];
      if (!items.length) return;
      idx = Math.max(0, Math.min(items.length - 1, start || 0));
      trigger = triggerEl || document.activeElement;
      isOpen = true;
      box.hidden = false;
      root.classList.add('is-lb-open');
      render();
      document.addEventListener('keydown', onKey, true);
      if (btnClose) btnClose.focus();
    }

    function close() {
      if (!isOpen) return;
      isOpen = false;
      box.hidden = true;
      root.classList.remove('is-lb-open');
      setZoom(false);
      document.removeEventListener('keydown', onKey, true);
      var t = trigger;
      trigger = null;
      if (t && typeof t.focus === 'function') {
        try {
          t.focus({ preventScroll: true });
        } catch (_) {
          t.focus();
        }
      }
    }

    window.MBLightbox = { open: open, close: close };

    if (btnClose) btnClose.addEventListener('click', close);
    if (btnPrev) btnPrev.addEventListener('click', function () { go(-1); });
    if (btnNext) btnNext.addEventListener('click', function () { go(1); });
    if (btnZoom) btnZoom.addEventListener('click', function () { setZoom(!zoomed); });
    if (stageEl) stageEl.addEventListener('click', function () { setZoom(!zoomed); });
    box.addEventListener('click', function (e) {
      if (e.target && e.target.getAttribute && e.target.getAttribute('data-lb-close') !== null) close();
    });

    /* 06 章双机位图：通用 [data-zoom-src] 触发单图灯箱 */
    $$('[data-zoom-src]').forEach(function (el) {
      el.addEventListener('click', function () {
        open(
          [
            {
              src: el.getAttribute('data-zoom-src'),
              alt: el.getAttribute('data-zoom-alt') || '',
              title: el.getAttribute('data-zoom-title') || '',
              caption: el.getAttribute('data-zoom-cap') || '',
            },
          ],
          0,
          el
        );
      });
    });
  })();

  /* ------------------------------------------------------------------ */
  /* 9c. 29 套主题索引墙：从构建注入的 JSON 渲染，点击展开               */
  /* ------------------------------------------------------------------ */
  (function initThemeWall() {
    var host = $('#themeWall');
    var dataEl = $('#themesData');
    if (!host || !dataEl) return;
    var data;
    try {
      data = JSON.parse(dataEl.textContent);
    } catch (_) {
      return;
    }
    if (!data || !data.groups || !data.groups.length) return;
    var pad = function (n) {
      return n < 10 ? '0' + n : String(n);
    };
    var frag = document.createDocumentFragment();
    var buttons = [];

    data.groups.forEach(function (g) {
      var sec = document.createElement('section');
      sec.className = 'twall__group';
      var h = document.createElement('h3');
      h.className = 'twall__gt';
      var span = document.createElement('span');
      span.textContent = g.label;
      var small = document.createElement('small');
      small.textContent = g.items.length + ' 套';
      h.appendChild(span);
      h.appendChild(small);
      sec.appendChild(h);
      var ol = document.createElement('ol');
      ol.className = 'twall__list';
      g.items.forEach(function (it) {
        var li = document.createElement('li');
        li.className = 'twall__item';
        var btn = document.createElement('button');
        btn.className = 'twall__btn';
        btn.type = 'button';
        btn.setAttribute('aria-expanded', 'false');
        var panelId = 'tw-panel-' + it.key;
        btn.setAttribute('aria-controls', panelId);
        btn.setAttribute('data-theme-key', it.key);
        var no = document.createElement('span');
        no.className = 'twall__no';
        no.textContent = pad(it.no);
        var name = document.createElement('span');
        name.className = 'twall__name';
        name.textContent = it.name;
        var key = document.createElement('code');
        key.className = 'twall__key';
        key.textContent = it.key;
        var tag = document.createElement('span');
        tag.className = 'twall__tag';
        tag.textContent = it.tagline;
        var plus = document.createElement('span');
        plus.className = 'twall__plus';
        plus.setAttribute('aria-hidden', 'true');
        plus.textContent = '+';
        btn.appendChild(no);
        btn.appendChild(name);
        btn.appendChild(key);
        btn.appendChild(tag);
        btn.appendChild(plus);

        var panel = document.createElement('div');
        panel.className = 'twall__panel';
        panel.id = panelId;
        panel.hidden = true;
        if (it.shots && (it.shots.light || it.shots.dark)) {
          var fig = document.createElement('figure');
          var img = document.createElement('img');
          img.loading = 'lazy';
          img.alt = 'Mini Browser 0.1.195 真机截图：' + it.name + ' 主题';
          img.setAttribute('data-shot-light', it.shots.light || it.shots.dark || '');
          img.setAttribute('data-shot-dark', it.shots.dark || '');
          img.setAttribute('src', it.shots.light || it.shots.dark);
          img.width = 1440;
          img.height = 900;
          var fc = document.createElement('figcaption');
          fc.textContent = '0.1.195 真机 · ' + it.name + '（' + it.key + '）';
          fig.appendChild(img);
          fig.appendChild(fc);
          panel.appendChild(fig);
        } else {
          var p = document.createElement('p');
          var b = document.createElement('b');
          b.textContent = '应用内 设置 → 外观 → 配色主题';
          p.appendChild(b);
          p.appendChild(document.createTextNode(' 查看 · 该主题暂无 0.1.195 真机截图，这里不放示意图。'));
          panel.appendChild(p);
        }
        li.appendChild(btn);
        li.appendChild(panel);
        ol.appendChild(li);

        btn.addEventListener('click', function () {
          var wasOpen = btn.getAttribute('aria-expanded') === 'true';
          buttons.forEach(function (o) {
            if (o !== btn && o.getAttribute('aria-expanded') === 'true') {
              o.setAttribute('aria-expanded', 'false');
              var op = document.getElementById(o.getAttribute('aria-controls'));
              if (op) op.hidden = true;
            }
          });
          btn.setAttribute('aria-expanded', wasOpen ? 'false' : 'true');
          panel.hidden = wasOpen;
        });
        buttons.push(btn);
      });
      sec.appendChild(ol);
      frag.appendChild(sec);
    });
    host.innerHTML = '';
    host.appendChild(frag);

    host.addEventListener('keydown', function (e) {
      var i = buttons.indexOf(document.activeElement);
      if (i < 0) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        var next = (i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next].focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        buttons[0].focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        buttons[buttons.length - 1].focus();
      } else if (e.key === 'Escape') {
        var any = false;
        buttons.forEach(function (o) {
          if (o.getAttribute('aria-expanded') === 'true') {
            any = true;
            o.setAttribute('aria-expanded', 'false');
            var p = document.getElementById(o.getAttribute('aria-controls'));
            if (p) p.hidden = true;
          }
        });
        if (any) e.preventDefault();
      }
    });
  })();

  /* ------------------------------------------------------------------ */
  /* 9d. 数字入场：进入视口时 count-up 到静态终值（900ms，只跑一次）     */
  /* ------------------------------------------------------------------ */
  (function initCount() {
    var els = $$('[data-count]');
    if (!els.length || reduceMotion) return;
    if (document.documentElement.getAttribute('data-motion') === 'off') return;
    if (!('IntersectionObserver' in window)) return;

    var jobs = [];
    els.forEach(function (el) {
      var node = null;
      for (var i = 0; i < el.childNodes.length; i++) {
        var n = el.childNodes[i];
        if (n.nodeType === 3 && /\d/.test(n.nodeValue)) {
          node = n;
          break;
        }
      }
      if (!node) return;
      var finalText = node.nodeValue.trim();
      var m = finalText.match(/^(\D*?)(\d+(?:\.\d+)?)(\D*)$/);
      if (!m) return;
      var target = parseFloat(m[2]);
      var decimals = (m[2].split('.')[1] || '').length;
      jobs.push({
        el: el,
        node: node,
        prefix: m[1],
        suffix: m[3],
        target: target,
        decimals: decimals,
        finalText: finalText,
        done: false,
      });
    });
    if (!jobs.length) return;

    function run(job) {
      if (job.done) return;
      job.done = true;
      var t0 = 0;
      var DUR = 900;
      function frame(now) {
        if (!t0) t0 = now;
        var p = Math.min(1, (now - t0) / DUR);
        var e = 1 - Math.pow(1 - p, 3);
        job.node.nodeValue = job.prefix + (job.target * e).toFixed(job.decimals) + job.suffix;
        if (p < 1) requestAnimationFrame(frame);
        else job.node.nodeValue = job.finalText;
      }
      requestAnimationFrame(frame);
    }

    /* 先归零，再等进入视口（无 JS 或降级时 HTML 静态终值原样显示） */
    jobs.forEach(function (job) {
      job.node.nodeValue = job.prefix + (0).toFixed(job.decimals) + job.suffix;
    });
    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          for (var i = 0; i < jobs.length; i++) {
            if (jobs[i].el === entry.target) {
              run(jobs[i]);
              break;
            }
          }
          io.unobserve(entry.target);
        });
      },
      { threshold: 0.35 }
    );
    jobs.forEach(function (job) {
      io.observe(job.el);
    });
  })();

  /* ------------------------------------------------------------------ */
  /* 10. 复制（SHA-256 / certutil 命令 / 驾驶模式启动命令）              */
  /* ------------------------------------------------------------------ */
  (function initCopy() {
    var buttons = $$('[data-copy]');
    if (!buttons.length) return;
    buttons.forEach(function (btn) {
      var label = btn.textContent;
      var timer = 0;

      function feedback(text) {
        btn.textContent = text;
        clearTimeout(timer);
        timer = setTimeout(function () {
          btn.textContent = label;
        }, 1600);
      }

      function selectTarget(el) {
        try {
          var range = document.createRange();
          range.selectNodeContents(el);
          var sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          return true;
        } catch (_) {
          return false;
        }
      }

      btn.addEventListener('click', function () {
        var target = $(btn.getAttribute('data-copy') || '');
        if (!target) return;
        var text = (target.textContent || '').trim();
        if (!text) return;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(
            function () {
              feedback('已复制');
            },
            function () {
              feedback(selectTarget(target) ? '已选中，请复制' : '请手动选择');
            }
          );
        } else {
          feedback(selectTarget(target) ? '已选中，请复制' : '请手动选择');
        }
      });
    });
  })();

  /* ------------------------------------------------------------------ */
  /* 11. 移动端章节目录（≤1179px 显示目录按钮）                          */
  /* ------------------------------------------------------------------ */
  (function initDirMenu() {
    var btn = $('#dirToggle');
    var menu = $('#dirMenu');
    if (!btn || !menu) return;
    var links = $$('a[data-dir-link]', menu);
    var open = false;

    function setOpen(next, focusFirst) {
      open = next;
      menu.hidden = !next;
      btn.setAttribute('aria-expanded', next ? 'true' : 'false');
      btn.setAttribute('aria-label', next ? '关闭章节目录' : '打开章节目录');
      if (next && focusFirst && links.length) links[0].focus();
    }

    function focusLink(i) {
      if (!links.length) return;
      links[(i + links.length) % links.length].focus();
    }

    btn.addEventListener('click', function () {
      setOpen(!open, false);
    });
    btn.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (!open) setOpen(true, true);
        else focusLink(0);
      }
    });
    menu.addEventListener('keydown', function (e) {
      var idx = links.indexOf(document.activeElement);
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false, false);
        btn.focus();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        focusLink(idx + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        focusLink(idx - 1);
      } else if (e.key === 'Home') {
        e.preventDefault();
        focusLink(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        focusLink(links.length - 1);
      } else if (e.key === 'Tab') {
        setTimeout(function () {
          if (open && !menu.contains(document.activeElement) && document.activeElement !== btn) setOpen(false, false);
        }, 0);
      }
    });
    links.forEach(function (a) {
      a.addEventListener('click', function () {
        setOpen(false, false);
      });
    });
    document.addEventListener('click', function (e) {
      if (!open) return;
      if (menu.contains(e.target) || btn.contains(e.target)) return;
      setOpen(false, false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && open) {
        setOpen(false, false);
        btn.focus();
      }
    });
    window.addEventListener('resize', function () {
      if (open && window.innerWidth > 1179) setOpen(false, false);
    });
  })();

  /* ------------------------------------------------------------------ */
  /* 12. 键盘捷径：/ 与 Ctrl/⌘+K 聚焦地址栏演示；Esc 清空               */
  /* ------------------------------------------------------------------ */
  (function initKeys() {
    function isEditable(el) {
      if (!el || !el.tagName) return false;
      var tag = el.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
      return !!el.isContentEditable;
    }

    function focusIntent() {
      var input = $('#intentInput');
      if (!input) return;
      var sec = $('#omnibox');
      if (sec) {
        var r = sec.getBoundingClientRect();
        if (r.top > window.innerHeight * 0.45 || r.bottom < 0) {
          sec.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
        }
      }
      try {
        input.focus({ preventScroll: true });
      } catch (_) {
        input.focus();
      }
      try {
        input.select();
      } catch (_) {}
    }

    document.addEventListener('keydown', function (e) {
      if (e.defaultPrevented || e.isComposing) return;
      var mod = e.ctrlKey || e.metaKey;
      var key = e.key || '';

      if (mod && !e.altKey && !e.shiftKey && key.toLowerCase() === 'k') {
        e.preventDefault();
        focusIntent();
        return;
      }
      if (key === '/' && !mod && !e.altKey && !isEditable(e.target)) {
        e.preventDefault();
        focusIntent();
        return;
      }
      if (key === 'Escape' && e.target && e.target.id === 'intentInput') {
        if (e.target.value) {
          e.target.value = '';
          e.target.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
    });
  })();

  /* ------------------------------------------------------------------ */
  /* 13. 本机核对安装包：分块读取 + 纯 JS SHA-256，不上传、不联网       */
  /* ------------------------------------------------------------------ */
  (function initVerify() {
    var drop = $('#verifyDrop');
    var fileInput = $('#verifyFile');
    var runBox = $('#verifyRun');
    var bar = $('#verifyBar');
    var fill = $('#verifyFill');
    var pctEl = $('#verifyPct');
    var bytesEl = $('#verifyBytes');
    var cancelBtn = $('#verifyCancel');
    var outBox = $('#verifyOut');
    var verdictEl = $('#verifyVerdict');
    var actualEl = $('#verifyActual');
    var againBtn = $('#verifyAgain');
    if (!drop || !fileInput || !runBox || !outBox) return;

    var CHUNK = 4 * 1024 * 1024;
    var MAX_BYTES = 1024 * 1024 * 1024; /* 超过 1 GB 的文件明显不是本页安装包（约 150 MB） */
    var job = null;
    var seq = 0;

    /* Worker 内同源加载 assets/js/sha256.js（与页面共用一份实现） */
    var WORKER_SRC = [
      "self.onmessage = function (e) {",
      "  var d = e.data || {};",
      "  if (d.type === 'init') {",
      "    try { importScripts(d.url); } catch (err) { self.postMessage({ type: 'error', message: String((err && err.message) || err) }); return; }",
      "    if (!self.MBSha256 || typeof self.MBSha256.create !== 'function') { self.postMessage({ type: 'error', message: 'sha-missing' }); return; }",
      "    self.__mbh = self.MBSha256.create();",
      "    self.postMessage({ type: 'ready' });",
      "    return;",
      "  }",
      "  if (d.type === 'chunk') {",
      "    try { self.__mbh.update(new Uint8Array(d.buf)); self.postMessage({ type: 'ack' }); }",
      "    catch (err) { self.postMessage({ type: 'error', message: String((err && err.message) || err) }); }",
      "    return;",
      "  }",
      "  if (d.type === 'finish') {",
      "    try { self.postMessage({ type: 'done', digest: self.__mbh.digestHex() }); }",
      "    catch (err) { self.postMessage({ type: 'error', message: String((err && err.message) || err) }); }",
      "  }",
      "};",
    ].join('\n');

    function expectedSha() {
      var ev = window.MB_EVIDENCE;
      if (ev && ev.installer && ev.installer.sha256) return String(ev.installer.sha256).toLowerCase();
      var val = $('#shaVal');
      return val ? val.textContent.trim().toLowerCase() : '';
    }

    function versionText() {
      var ev = window.MB_EVIDENCE;
      return (ev && ev.version) || '当前';
    }

    function fmtBytes(n) {
      if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
      if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
      return n + ' B';
    }

    function setProgress(hashed, total) {
      var ratio = total > 0 ? Math.max(0, Math.min(1, hashed / total)) : 0;
      var pct = Math.floor(ratio * 100);
      if (fill) fill.style.width = (ratio * 100).toFixed(1) + '%';
      if (bar) bar.setAttribute('aria-valuenow', String(pct));
      if (pctEl) pctEl.textContent = pct + '%';
      if (bytesEl) bytesEl.textContent = fmtBytes(hashed) + ' / ' + fmtBytes(total);
    }

    function setBusy(on) {
      drop.disabled = on;
      drop.setAttribute('aria-busy', on ? 'true' : 'false');
    }

    function resetIdle(focusDrop) {
      job = null;
      runBox.hidden = true;
      outBox.hidden = true;
      outBox.removeAttribute('data-tone');
      setBusy(false);
      fileInput.value = '';
      if (focusDrop) {
        try {
          drop.focus();
        } catch (_) {}
      }
    }

    function showResult(tone, verdict, actual) {
      runBox.hidden = true;
      outBox.hidden = false;
      outBox.setAttribute('data-tone', tone);
      if (verdictEl) verdictEl.textContent = verdict;
      if (actualEl) actualEl.textContent = actual;
      setBusy(false);
    }

    function fail(message) {
      resetIdle(false);
      showResult('bad', message, '未计算');
    }

    function makeWorker() {
      if (typeof Worker !== 'function' || typeof Blob !== 'function' || !window.URL || !URL.createObjectURL) return null;
      try {
        var blob = new Blob([WORKER_SRC], { type: 'text/javascript' });
        var url = URL.createObjectURL(blob);
        var w = new Worker(url);
        try {
          URL.revokeObjectURL(url);
        } catch (_) {}
        return w;
      } catch (_) {
        return null;
      }
    }

    function hashInWorker(file, myJob, onProgress) {
      return new Promise(function (resolve, reject) {
        var w = makeWorker();
        if (!w) {
          reject(new Error('worker-unavailable'));
          return;
        }
        myJob.worker = w;
        var url = new URL('assets/js/sha256.js', document.baseURI).href;
        var offset = 0;
        var settled = false;

        function done(err, digest) {
          if (settled) return;
          settled = true;
          try {
            w.terminate();
          } catch (_) {}
          if (myJob.worker === w) myJob.worker = null;
          if (err) reject(err);
          else resolve(digest);
        }

        w.onerror = function () {
          done(new Error('worker-error'));
        };
        w.onmessage = function (e) {
          var d = e.data || {};
          if (d.type === 'ready') {
            sendNext();
          } else if (d.type === 'ack') {
            onProgress(offset, file.size);
            sendNext();
          } else if (d.type === 'done') {
            done(null, String(d.digest || '').toLowerCase());
          } else if (d.type === 'error') {
            done(new Error(d.message || 'worker-error'));
          }
        };

        function sendNext() {
          if (myJob.cancelled) {
            done(new Error('cancelled'));
            return;
          }
          if (offset >= file.size) {
            w.postMessage({ type: 'finish' });
            return;
          }
          var end = Math.min(file.size, offset + CHUNK);
          file
            .slice(offset, end)
            .arrayBuffer()
            .then(
              function (buf) {
                if (myJob.cancelled || settled) {
                  done(new Error('cancelled'));
                  return;
                }
                offset = end;
                w.postMessage({ type: 'chunk', buf: buf }, [buf]);
              },
              function () {
                done(new Error('read-error'));
              }
            );
        }

        w.postMessage({ type: 'init', url: url });
      });
    }

    function hashOnMain(file, myJob, onProgress) {
      return new Promise(function (resolve, reject) {
        var h = window.MBSha256 && typeof window.MBSha256.create === 'function' ? window.MBSha256.create() : null;
        if (!h) {
          reject(new Error('sha-missing'));
          return;
        }
        var offset = 0;

        function step() {
          if (myJob.cancelled) {
            reject(new Error('cancelled'));
            return;
          }
          if (offset >= file.size) {
            try {
              resolve(h.digestHex().toLowerCase());
            } catch (err) {
              reject(err);
            }
            return;
          }
          var end = Math.min(file.size, offset + CHUNK);
          file
            .slice(offset, end)
            .arrayBuffer()
            .then(
              function (buf) {
                if (myJob.cancelled) {
                  reject(new Error('cancelled'));
                  return;
                }
                try {
                  h.update(new Uint8Array(buf));
                } catch (err) {
                  reject(err);
                  return;
                }
                offset = end;
                onProgress(offset, file.size);
                setTimeout(step, 0);
              },
              function () {
                reject(new Error('read-error'));
              }
            );
        }

        step();
      });
    }

    function handleFile(file) {
      if (!file || job) return;
      runBox.hidden = true;
      outBox.hidden = true;
      outBox.removeAttribute('data-tone');

      var name = String(file.name || '');
      if (!/\.exe$/i.test(name)) {
        fail('请选择 .exe 安装包（当前文件：' + (name ? (name.length > 48 ? name.slice(0, 45) + '…' : name) : '未命名') + '）');
        return;
      }
      if (!file.size) {
        fail('这个文件是空的（0 字节），不是完整的安装包。');
        return;
      }
      if (file.size > MAX_BYTES) {
        fail('这个文件超过 1 GB（' + fmtBytes(file.size) + '），不像 Mini Browser 安装包（约 150 MB），已停止核对。');
        return;
      }

      var myJob = { token: ++seq, cancelled: false, worker: null };
      job = myJob;
      setBusy(true);
      runBox.hidden = false;
      outBox.hidden = true;
      setProgress(0, file.size);

      function onProgress(hashed, total) {
        if (job !== myJob || myJob.cancelled) return;
        setProgress(hashed, total);
      }

      var p = hashInWorker(file, myJob, onProgress).catch(function (err) {
        if (myJob.cancelled || (err && err.message === 'cancelled')) throw err;
        /* Worker 不可用或加载失败（例如以 file:// 打开）：退回主线程分块计算 */
        if (myJob.worker) {
          try {
            myJob.worker.terminate();
          } catch (_) {}
          myJob.worker = null;
        }
        setProgress(0, file.size);
        return hashOnMain(file, myJob, onProgress);
      });

      p.then(function (digest) {
        if (job !== myJob || myJob.cancelled) return;
        job = null;
        setProgress(file.size, file.size);
        var expected = expectedSha();
        var ok = !!expected && digest === expected;
        var ver = versionText();
        if (ok) {
          showResult('ok', '✓ 与页面公布值一致 · 可以放心安装（' + ver + ' · ' + fmtBytes(file.size) + '）。', digest);
        } else {
          var sizeNote = '';
          var ev = window.MB_EVIDENCE;
          if (ev && ev.installer && typeof ev.installer.size === 'number' && ev.installer.size !== file.size) {
            sizeNote = '文件大小 ' + fmtBytes(file.size) + '，页面公布为 ' + fmtBytes(ev.installer.size) + '。';
          }
          showResult('bad', '✗ 不一致，请勿安装 · 这个文件的哈希与页面公布的 ' + ver + ' 安装包不同，请重新下载。' + sizeNote, digest);
        }
        fileInput.value = '';
      }).catch(function (err) {
        if (job !== myJob || myJob.cancelled) return;
        job = null;
        var msg = err && err.message;
        var text =
          msg === 'read-error'
            ? '读取文件失败，请确认文件未被占用后重试。'
            : msg === 'sha-missing'
              ? '校验脚本未加载，请刷新页面重试。'
              : '校验过程中出错，请重试。';
        showResult('bad', text, '未完成');
        fileInput.value = '';
      });
    }

    function cancel() {
      if (!job) return;
      var myJob = job;
      myJob.cancelled = true;
      if (myJob.worker) {
        try {
          myJob.worker.terminate();
        } catch (_) {}
        myJob.worker = null;
      }
      resetIdle(true);
    }

    drop.addEventListener('click', function () {
      if (drop.disabled) return;
      fileInput.click();
    });
    fileInput.addEventListener('change', function () {
      var f = fileInput.files && fileInput.files[0];
      if (f) handleFile(f);
    });

    ['dragenter', 'dragover'].forEach(function (evt) {
      drop.addEventListener(evt, function (e) {
        e.preventDefault();
        if (e.dataTransfer) {
          try {
            e.dataTransfer.dropEffect = 'copy';
          } catch (_) {}
        }
        if (!drop.disabled) drop.classList.add('is-over');
      });
    });
    drop.addEventListener('dragleave', function (e) {
      if (e.relatedTarget && drop.contains(e.relatedTarget)) return;
      drop.classList.remove('is-over');
    });
    drop.addEventListener('drop', function (e) {
      e.preventDefault();
      drop.classList.remove('is-over');
      if (drop.disabled) return;
      var dt = e.dataTransfer;
      var f = dt && dt.files && dt.files[0];
      if (f) handleFile(f);
    });
    /* 防止拖偏时浏览器直接打开文件、冲掉当前页面 */
    document.addEventListener('dragover', function (e) {
      e.preventDefault();
    });
    document.addEventListener('drop', function (e) {
      e.preventDefault();
    });

    cancelBtn.addEventListener('click', cancel);
    againBtn.addEventListener('click', function () {
      resetIdle(true);
    });
  })();
})();
