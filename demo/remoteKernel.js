/**
 * /app 完整模式的前端遥控器（/app 默认启用，?legacy=1 回退旧只读模式）。
 *
 * 页面不再用 iframe 渲染第三方站点，而是：
 *   - 显示服务端真实 Chromium 通过 CDP 推来的无损 PNG 帧（可选 JPEG）；
 *     帧的物理像素按 stage 尺寸 × devicePixelRatio 产出，1:1 贴到屏幕上不发糊；
 *   - 把鼠标 / 滚轮 / 键盘 / IME 事件转发给内核；
 *   - 接收标题、URL、加载失败、弹窗、JS 对话框等事件并回调 UI。
 *
 * 这样页面的 origin 始终是目标站点自己的，Cookie / localStorage / WebAuthn /
 * OAuth redirect / 支付跳转 / DRM 授权都由 Chromium 原生处理。
 */
(function () {
  'use strict';

  var listeners = {};
  var ws = null;
  var ready = false;
  var queue = [];
  var activeTabId = null;
  var viewW = 1280; // CSS 视口尺寸，只用于把鼠标坐标换算回内核
  var viewH = 720;
  var dpr = 1; // 与内核 Emulation.deviceScaleFactor 对齐
  var frameFormat = 'png';
  var frameCount = 0;
  var claims = new Map(); // url -> targetId（window.open 产生，等待 UI 认领）
  var retryMs = 1000;
  var resizeTimer = null;
  var lastSize = { w: 0, h: 0, d: 0 };
  var composing = false; // 中文输入法是否处于组合态（拼音未上屏）
  var suppressInput = false; // compositionend 后抑制紧随其后的等价 input 事件

  var api = {
    ready: false,
    frameCount: 0,
    on: function (name, fn) {
      if (!listeners[name]) listeners[name] = [];
      listeners[name].push(fn);
    },
    navigate: function (tabId, url) {
      var targetId = claims.get(url);
      if (targetId) {
        claims.delete(url);
        send({ t: 'attach', tabId: String(tabId), targetId: targetId, claim: true });
      } else {
        send({ t: 'navigate', tabId: String(tabId), url: String(url) });
      }
      // 地址栏按回车导航后，焦点仍留在地址栏，keyHandler 会把它判定为 UI 输入框
      // 而吞掉所有按键 —— 这就是「进入网站后打不了字」的主因。导航完成即交回输入代理。
      focusIme();
    },
    activate: function (tabId) {
      activeTabId = String(tabId);
      send({ t: 'activate', tabId: activeTabId });
      focusIme();
    },
    back: function (tabId) {
      send({ t: 'back', tabId: String(tabId) });
    },
    forward: function (tabId) {
      send({ t: 'forward', tabId: String(tabId) });
    },
    reload: function (tabId) {
      send({ t: 'reload', tabId: String(tabId) });
    },
    stop: function (tabId) {
      send({ t: 'stop', tabId: String(tabId) });
    },
    close: function (tabId) {
      send({ t: 'close', tabId: String(tabId) });
    },
    resize: resize,
    show: function (visible) {
      if (view) view.style.display = visible ? 'block' : 'none';
    },
    status: function () {
      return {
        ready: ready,
        frames: frameCount,
        width: viewW,
        height: viewH,
        dpr: dpr,
        format: frameFormat,
      };
    },
    // 仅供自动化验证断言：键盘映射是无副作用纯函数，不触碰 DOM / WebSocket。
    // 生产代码走 keyHandler → mapKeyEvent → send 的同一条路径。
    __mapKeyEvent: function (e) {
      return mapKeyEvent(e);
    },
  };
  // 主脚本在 dynamic script 加载完成前可能已经发起导航：消费它留下的调用队列
  var stub = window.remoteKernel;
  window.remoteKernel = api;
  if (stub && Array.isArray(stub._q)) {
    stub._q.forEach(function (call) {
      var name = call[0];
      var args = call.slice(1);
      if (name === 'on') api.on.apply(api, args);
      else if (typeof api[name] === 'function') api[name].apply(api, args);
    });
  }

  function emit(name, payload) {
    (listeners[name] || []).forEach(function (fn) {
      try {
        fn(payload);
      } catch (e) {
        /* 忽略回调异常 */
      }
    });
  }

  function send(msg) {
    if (!ws || ws.readyState !== 1 || !ready) {
      queue.push(msg);
      return;
    }
    try {
      ws.send(JSON.stringify(msg));
    } catch (e) {
      queue.push(msg);
    }
  }

  function flush() {
    var pending = queue.splice(0);
    pending.forEach(function (m) {
      try {
        ws.send(JSON.stringify(m));
      } catch (e) {
        /* 断线会重连 */
      }
    });
  }

  var view, ime, stage, errBox;
  var failures = 0;

  function mount() {
    stage = document.getElementById('stage');
    if (!stage) return;
    errBox = document.createElement('div');
    errBox.id = 'kernelError';
    Object.assign(errBox.style, {
      position: 'absolute',
      inset: '0',
      display: 'none',
      zIndex: '20',
      background: '#fff',
      color: '#333',
      padding: '48px',
      font: '14px/1.7 sans-serif',
    });
    stage.appendChild(errBox);
    view = document.createElement('img');
    view.id = 'kernelView';
    view.alt = '远程浏览器画面';
    view.draggable = false;
    Object.assign(view.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      objectFit: 'fill',
      background: '#fff',
      display: 'none',
      userSelect: 'none',
      zIndex: '5',
      // 帧已按 DPR 产出物理像素，让浏览器做常规高质量缩放即可；
      // pixelated 会在非整数 DPR（1.25/1.5）下产生锯齿，反而更糊。
      imageRendering: 'auto',
    });
    stage.insertBefore(view, document.getElementById('frames'));

    // 透明输入代理：承接中文 IME 与剪贴板事件，不遮挡鼠标。
    // 位置跟随最近一次点击，让输入法候选框出现在用户正在输入的地方，而不是屏幕左上角。
    ime = document.createElement('textarea');
    ime.id = 'kernelIme';
    ime.setAttribute('autocomplete', 'off');
    ime.setAttribute('autocorrect', 'off');
    ime.setAttribute('spellcheck', 'false');
    ime.setAttribute('autocapitalize', 'off');
    Object.assign(ime.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      width: '2px',
      height: '2px',
      opacity: '0',
      border: '0',
      padding: '0',
      zIndex: '6',
      resize: 'none',
      overflow: 'hidden',
    });
    stage.appendChild(ime);

    view.addEventListener('contextmenu', function (e) {
      e.preventDefault();
    });
    view.addEventListener('mousedown', mouseHandler('mousePressed'));
    view.addEventListener('mouseup', mouseHandler('mouseReleased'));
    view.addEventListener('mousemove', mouseHandler('mouseMoved'));
    view.addEventListener('click', function () {
      focusIme();
    });
    view.addEventListener(
      'wheel',
      function (e) {
        e.preventDefault();
        var p = point(e);
        send({
          t: 'mouse',
          tabId: activeTabId,
          type: 'mouseWheel',
          x: p.x,
          y: p.y,
          deltaX: e.deltaX,
          deltaY: e.deltaY,
        });
      },
      { passive: false },
    );

    document.addEventListener('keydown', keyHandler, true);
    document.addEventListener('keyup', keyHandler, true);
    // 粘贴：剪贴板在 /app 侧，必须由遥控器读出文本再以 insertText 送进内核。
    // 否则 Ctrl+V 只会把内容粘进这个隐形 textarea，而 Ctrl+V 的 keyDown 还会在内核里插一个 'v'。
    document.addEventListener(
      'paste',
      function (e) {
        if (!activeTabId || isUiTarget(e.target)) return;
        var text = e.clipboardData && e.clipboardData.getData('text/plain');
        if (text) send({ t: 'insertText', tabId: activeTabId, text: text });
        e.preventDefault();
      },
      true,
    );

    // ---- 中文输入法：组合态只回显、不提交；最终文本只在 compositionend 提交一次 ----
    ime.addEventListener('compositionstart', function () {
      composing = true;
      suppressInput = false;
      send({ t: 'ime', tabId: activeTabId, text: '', selectionStart: 0, selectionEnd: 0 });
    });
    ime.addEventListener('compositionupdate', function (e) {
      if (!composing) return;
      var t = e.data || '';
      // imeSetComposition 把拼音/候选下划线同步到内核页面当前焦点输入框，
      // 用户能看见正在输入的内容，而不是选字后才突然冒出来。
      send({
        t: 'ime',
        tabId: activeTabId,
        text: t,
        selectionStart: t.length,
        selectionEnd: t.length,
      });
    });
    ime.addEventListener('compositionend', function (e) {
      composing = false;
      suppressInput = true; // Chrome 在 compositionend 之后还会派发一次 input，必须去重
      var final = e.data || '';
      if (final)
        send({
          t: 'ime',
          tabId: activeTabId,
          text: '',
          selectionStart: 0,
          selectionEnd: 0,
          commit: final,
        });
      ime.value = '';
      setTimeout(function () {
        suppressInput = false;
      }, 0); // 少数 IME 不派发后续 input
    });
    ime.addEventListener('input', function (e) {
      var v = ime.value;
      ime.value = '';
      if (composing || e.isComposing) return; // 组合中间态绝不当作最终文本
      if (suppressInput) {
        suppressInput = false;
        return;
      } // 与 compositionend 重复
      if (v) send({ t: 'insertText', tabId: activeTabId, text: v });
    });

    // 必须包一层：ResizeObserver / resize 事件会把 entries / Event 当第一个参数传进来，
    // 直接把 resize 作为回调会绕过去重与防抖，导致 screencast 被反复重启、画面闪黑。
    if (window.ResizeObserver)
      new ResizeObserver(function () {
        resize();
      }).observe(stage);
    window.addEventListener('resize', function () {
      resize();
    });
    resize();
  }

  function point(e) {
    var r = view.getBoundingClientRect();
    return {
      x: Math.max(0, (e.clientX - r.left) * (viewW / Math.max(1, r.width))),
      y: Math.max(0, (e.clientY - r.top) * (viewH / Math.max(1, r.height))),
    };
  }

  function mouseHandler(type) {
    return function (e) {
      if (!activeTabId) return;
      var p = point(e);
      var button = e.button === 1 ? 'middle' : e.button === 2 ? 'right' : 'left';
      send({
        t: 'mouse',
        tabId: activeTabId,
        type: type,
        x: p.x,
        y: p.y,
        button: type === 'mouseMoved' ? 'none' : button,
        buttons: e.buttons || 0,
        clickCount: type === 'mouseMoved' ? 0 : e.detail || 1,
      });
      if (type === 'mousePressed') {
        // 把隐形 textarea 挪到点击处：中文输入法的候选框会跟着它的位置走
        if (stage && ime) {
          var sr = stage.getBoundingClientRect();
          ime.style.left = Math.max(0, e.clientX - sr.left) + 'px';
          ime.style.top = Math.max(0, e.clientY - sr.top) + 'px';
        }
        setTimeout(function () {
          focusIme();
        }, 0);
      }
    };
  }

  function isUiTarget(target) {
    if (!target || !target.closest) return false;
    return (
      !!target.closest(
        '#addrInput, #findInput, #proxyInput, .addr-input, input, textarea, [contenteditable="true"]',
      ) && target.id !== 'kernelIme'
    );
  }

  /**
   * DOM KeyboardEvent → /kernel 的 key 消息（纯函数，便于自动化断言）。
   *
   * 关键规则：只有「不带 Ctrl/Alt/Meta 的可打印字符」才附 text。
   * CDP Input.dispatchKeyEvent 的 text 字段会无条件把字符插进页面；
   * 旧实现给 Ctrl+A / Ctrl+C / Ctrl+V 也带上 text，于是按快捷键会在目标
   * 输入框里额外插入 'a'/'c'/'v'，表现为「输入乱码 / 多出字符」。
   * 组合键只需把修饰键状态送进内核（全选、复制、粘贴由页面自己处理）。
   */
  function mapKeyEvent(e) {
    var modifiers =
      (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
    var base = {
      t: 'key',
      key: e.key || '',
      code: e.code || '',
      vk: e.keyCode || 0,
      modifiers: modifiers,
    };
    if (e.type !== 'keydown') return Object.assign({}, base, { type: 'keyUp' });
    var shortcut = !!(e.altKey || e.ctrlKey || e.metaKey);
    var printable = !!e.key && e.key.length === 1 && !shortcut;
    return Object.assign({}, base, {
      type: printable ? 'keyDown' : 'rawKeyDown',
      text: printable ? e.key : undefined,
    });
  }

  function keyHandler(e) {
    if (!activeTabId || isUiTarget(e.target)) return;
    // IME 组合期的 keydown（key='Process' / keyCode=229）由 composition* 事件负责，
    // 绝不能当普通按键转发，否则会把输入法过程键送进内核。
    if (composing || e.isComposing || e.key === 'Process' || e.keyCode === 229) return;
    var msg = mapKeyEvent(e);
    msg.tabId = activeTabId;
    send(msg);
    // 非 Ctrl/Meta 按键拦掉 /app 默认行为（空格滚动、Tab 移焦、字符落进隐形框）。
    // Ctrl/Meta 组合保留默认，让地址栏快捷键与系统 paste 事件照常工作。
    if (e.type === 'keydown' && !e.ctrlKey && !e.metaKey) e.preventDefault();
  }

  /**
   * 把焦点交回隐形输入代理。/app 里只有它承接键盘与 IME；若焦点停在地址栏，
   * keyHandler 会按 UI 输入框处理而吞掉所有按键（导航后打不了字的主因）。
   * 用户正在其它 UI 输入框（查找框、设置表单）里编辑时不抢焦点。
   */
  function focusIme() {
    if (!ime || !activeTabId) return;
    var a = document.activeElement;
    if (a === ime) return;
    if (
      a &&
      a !== document.body &&
      a.id !== 'addrInput' &&
      a.id !== 'startInput' &&
      a.matches &&
      a.matches('input, textarea, [contenteditable="true"]')
    )
      return;
    try {
      ime.focus({ preventScroll: true });
    } catch (err) {
      ime.focus();
    }
  }

  function resize() {
    if (!stage) return;
    var r = stage.getBoundingClientRect();
    var w = Math.round(r.width);
    var h = Math.round(r.height);
    var d = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    if (w === lastSize.w && h === lastSize.h && d === lastSize.d) return;
    // 防抖：拖动窗口时每次 ResizeObserver 回调都重启 screencast 会造成连续黑帧
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      resizeTimer = null;
      lastSize = { w: w, h: h, d: d };
      viewW = w;
      viewH = h;
      dpr = d;
      send({ t: 'resize', width: w, height: h, dpr: d });
    }, 120);
  }

  function connect() {
    var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(proto + '//' + location.host + '/kernel');
    ws.onopen = function () {
      retryMs = 1000;
      failures = 0;
      if (errBox) errBox.style.display = 'none';
      // hello 必须直发：send() 在 ready 之前会把消息排队，而队列只在收到
      // ready 之后才 flush —— 把 hello 排队会形成死锁，WS 永远连不上。
      try {
        ws.send(JSON.stringify({ t: 'hello' }));
      } catch (e) {
        /* 断线会重连 */
      }
    };
    ws.onmessage = function (ev) {
      var m;
      try {
        m = JSON.parse(ev.data);
      } catch (e) {
        return;
      }
      if (m.t === 'connected') return;
      if (m.t === 'ready') {
        ready = true;
        api.ready = true;
        emit('ready', m);
        flush();
        // 重连后服务端是全新的 KernelClient（view 回到默认 1280×720 / dpr=1），
        // 必须重新上报，否则高 DPI 屏在断线重连后又变回 1x 糊画面。
        lastSize = { w: 0, h: 0, d: 0 };
        resize();
        // 重连 / 首屏就绪后恢复输入代理焦点，避免刷新页面后键盘被地址栏吞掉
        setTimeout(focusIme, 0);
        return;
      }
      if (m.t === 'frame') {
        if (m.tabId !== activeTabId) return;
        // m.w/h 是 CSS 视口尺寸（坐标换算用），m.pw/ph 才是这一帧的物理像素
        viewW = m.w || viewW;
        viewH = m.h || viewH;
        dpr = m.dpr || dpr;
        frameFormat = m.format || frameFormat;
        if (view) {
          view.src = 'data:image/' + (frameFormat === 'png' ? 'png' : 'jpeg') + ';base64,' + m.data;
        }
        frameCount += 1;
        api.frameCount = frameCount;
        emit('frame', { tabId: m.tabId });
        return;
      }
      if (m.t === 'title') {
        emit('title', m);
        return;
      }
      if (m.t === 'url') {
        emit('url', m);
        return;
      }
      if (m.t === 'fail') {
        emit('fail', m);
        return;
      }
      if (m.t === 'attached') {
        emit('attached', m);
        return;
      }
      if (m.t === 'newtab') {
        if (m.url) claims.set(m.url, m.targetId);
        emit('newtab', m);
        return;
      }
      if (m.t === 'tabClosed') {
        emit('tabClosed', m);
        return;
      }
      if (m.t === 'windowopen') {
        emit('windowopen', m);
        return;
      }
      if (m.t === 'dialog') {
        handleDialog(m);
        return;
      }
    };
    ws.onclose = function () {
      ready = false;
      api.ready = false;
      failures += 1;
      emit('disconnected', {});
      // 内核反复拉不起来时给出可操作的降级入口，不让 /app 白屏
      if (failures >= 3 && errBox) {
        errBox.textContent = '';
        var h = document.createElement('h3');
        h.textContent = '浏览器内核未就绪';
        var p = document.createElement('p');
        p.textContent =
          '本机需要可用的 Chrome / Edge / Electron，首次连接会自动启动。' +
          '请确认服务日志中的内核启动结果，或暂时切回旧的只读模式。';
        var a = document.createElement('a');
        a.href = '/app?legacy=1';
        a.textContent = '切换到只读模式';
        errBox.appendChild(h);
        errBox.appendChild(p);
        errBox.appendChild(a);
        errBox.style.display = 'block';
      }
      setTimeout(connect, retryMs);
      retryMs = Math.min(5000, retryMs * 2);
    };
    ws.onerror = function () {
      try {
        ws.close();
      } catch (e) {
        /* 忽略 */
      }
    };
  }

  function handleDialog(m) {
    var accept = true;
    var text = m.defaultValue || '';
    if (m.type === 'confirm') accept = window.confirm(m.message);
    else if (m.type === 'prompt') {
      var v = window.prompt(m.message, text);
      if (v === null) accept = false;
      else text = v;
    } else {
      window.alert(m.message);
    }
    send({ t: 'dialog', tabId: m.tabId, accept: accept, text: text });
  }

  if (document.readyState === 'loading') {
    document.addEventListener(
      'DOMContentLoaded',
      function () {
        mount();
        connect();
      },
      { once: true },
    );
  } else {
    mount();
    connect();
  }
})();
