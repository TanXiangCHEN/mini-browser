/**
 * 指纹采集脚本（注入到页面主世界执行，返回 Promise<JSON>）。
 *
 * 关键点：必须**立即调用**并返回 Promise，
 * 这样 Chrome 侧可用 CDP Runtime.evaluate(awaitPromise) 采集，
 * Electron 侧可用 executeJavaScript 采集，两端口径完全一致。
 */
(function collectFingerprint() {
  const out = { ua: navigator.userAgent };
  const safe = (k, fn) => {
    try {
      out[k] = fn();
    } catch (e) {
      out[k] = 'ERR:' + e.message;
    }
  };

  safe('webdriver', () => navigator.webdriver);
  safe('webdriverNativeGetter', () => {
    const d =
      Object.getOwnPropertyDescriptor(Navigator.prototype, 'webdriver') ||
      Object.getOwnPropertyDescriptor(navigator, 'webdriver');
    return !!(d && d.get && /\[native code\]/.test(String(d.get)));
  });
  safe('cdcKeys', () => Object.keys(window).filter((k) => /^cdc_/.test(k)).length);
  safe('chromeKeys', () => (window.chrome ? Object.keys(window.chrome).sort() : null));
  safe('hasChromeRuntime', () => !!(window.chrome && window.chrome.runtime));
  safe('hasChromeCsi', () => !!(window.chrome && window.chrome.csi));
  safe('hasChromeLoadTimes', () => !!(window.chrome && window.chrome.loadTimes));
  safe('hasChromeApp', () => !!(window.chrome && window.chrome.app));
  safe('pluginsLen', () => navigator.plugins.length);
  safe('pluginNames', () => Array.from(navigator.plugins).map((p) => p.name));
  safe('mimeTypesLen', () => navigator.mimeTypes.length);
  safe('uaDataBrands', () =>
    navigator.userAgentData
      ? navigator.userAgentData.brands.map((b) => b.brand + '|' + b.version).join(' , ')
      : null,
  );
  safe('uaDataMobile', () => (navigator.userAgentData ? navigator.userAgentData.mobile : null));
  safe('uaDataPlatform', () => (navigator.userAgentData ? navigator.userAgentData.platform : null));
  safe('hardwareConcurrency', () => navigator.hardwareConcurrency);
  safe('deviceMemory', () => navigator.deviceMemory);
  safe('maxTouchPoints', () => navigator.maxTouchPoints);
  safe('platform', () => navigator.platform);
  safe('languages', () => navigator.languages.join(','));
  safe('doNotTrack', () => navigator.doNotTrack);
  safe('globalPrivacyControl', () => navigator.globalPrivacyControl);
  safe('timezone', () => Intl.DateTimeFormat().resolvedOptions().timeZone);
  safe('screenW', () => screen.width);
  safe('screenH', () => screen.height);
  safe('availH', () => screen.availHeight);
  safe('outerW', () => window.outerWidth);
  safe('innerW', () => window.innerWidth);
  safe('innerH', () => window.innerHeight);
  safe('devicePixelRatio', () => window.devicePixelRatio);
  safe('webglRenderer', () => {
    const gl = document.createElement('canvas').getContext('webgl');
    const d = gl && gl.getExtension('WEBGL_debug_renderer_info');
    return gl
      ? d
        ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER)
      : null;
  });
  safe('webglVendor', () => {
    const gl = document.createElement('canvas').getContext('webgl');
    const d = gl && gl.getExtension('WEBGL_debug_renderer_info');
    return gl ? (d ? gl.getParameter(d.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR)) : null;
  });
  safe('permissionsNotifications', () =>
    navigator.permissions
      .query({ name: 'notifications' })
      .then((s) => s.state)
      .catch(() => 'err'),
  );
  safe('permissionsGeolocation', () =>
    navigator.permissions
      .query({ name: 'geolocation' })
      .then((s) => s.state)
      .catch(() => 'err'),
  );
  safe('permissionsCamera', () =>
    navigator.permissions
      .query({ name: 'camera' })
      .then((s) => s.state)
      .catch(() => 'err'),
  );
  safe('notificationSupported', () => typeof Notification !== 'undefined');
  safe('mediaDevices', () => !!(navigator.mediaDevices && navigator.mediaDevices.enumerateDevices));
  safe('speechSynthesis', () => typeof speechSynthesis !== 'undefined');
  safe('connectionType', () => (navigator.connection ? navigator.connection.effectiveType : null));
  safe('hasIndexedDB', () => typeof indexedDB !== 'undefined');
  safe('hasWebRTC', () => typeof RTCPeerConnection !== 'undefined');
  safe('audioHash', () => {
    const ctx = new OfflineAudioContext(1, 5000, 44100);
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = 10000;
    const comp = ctx.createDynamicsCompressor();
    osc.connect(comp);
    comp.connect(ctx.destination);
    osc.start(0);
    return ctx.startRendering().then((buf) => {
      const d = buf.getChannelData(0);
      let s = 0;
      for (let i = 0; i < d.length; i++) s += Math.abs(d[i]);
      return s.toFixed(12);
    });
  });
  safe('canvasHash', () => {
    const c = document.createElement('canvas');
    c.width = 220;
    c.height = 40;
    const x = c.getContext('2d');
    x.textBaseline = 'top';
    x.font = '14px Arial';
    x.fillStyle = '#f60';
    x.fillRect(0, 0, 100, 20);
    x.fillStyle = '#069';
    x.fillText('CVE-2024-1234', 2, 15);
    x.fillStyle = 'rgba(102,204,0,0.7)';
    x.fillText('CVE-2024-1234', 4, 17);
    return c.toDataURL().slice(-120);
  });
  safe('perfNowResolution', () => {
    const t = [];
    for (let i = 0; i < 5; i++) t.push(performance.now());
    return Math.min(...t.slice(1).map((v, i) => v - t[i]));
  });
  safe('stackLimit', () => Error.stackTraceLimit);
  safe('errorStackHead', () => {
    try {
      null.x;
    } catch (e) {
      return String(e.stack).split('\n')[0];
    }
  });
  safe('iframeCount', () => document.querySelectorAll('iframe').length);
  safe('windowKeysCount', () => Object.keys(window).length);
  safe('screenOrient', () => (screen.orientation ? screen.orientation.type : null));
  safe('historyLength', () => history.length);
  safe('documentOrigin', () => location.origin);
  safe('hasChromeObj', () => typeof window.chrome);
  safe('electronInUA', () => /electron/i.test(navigator.userAgent));
  safe('processExists', () => typeof window.process);
  safe('requireExists', () => typeof window.require);
  safe('moduleExists', () => typeof window.module);
  safe('ipcRendererExists', () => typeof window.ipcRenderer);
  safe('electronApiInChrome', () => typeof window.electron);

  // 等所有 Promise 落定
  return Promise.all(Object.values(out).filter((v) => v && typeof v.then === 'function'))
    .then(() => new Promise((r) => setTimeout(r, 800)))
    .then(() => out);
})();
