'use strict';

/**
 * model3d · 渲染层独立 WebGL 查看器（零依赖，手写着色器）
 *
 * 只做一件事：把截图 + 面板几何画出来，支持拖拽旋转 / 滚轮缩放 / 重置。
 * 无 WebGL（无 GPU / 禁用硬件加速）时返回 supported=false，由调用方显示 2D 贴图降级。
 * 遵循 liquid-start.js 模式：独立脚本、独立全局、不撑大 app.js。
 */
(function installModel3DViewer() {
  const VS = `
    attribute vec3 aPos;
    attribute vec3 aNormal;
    attribute vec2 aUV;
    uniform mat4 uMVP;
    uniform mat3 uNormal;
    varying vec2 vUV;
    varying float vLight;
    void main() {
      vUV = aUV;
      vec3 n = normalize(uNormal * aNormal);
      vLight = 0.55 + 0.45 * max(dot(n, normalize(vec3(0.4, 0.7, 1.0))), 0.0);
      gl_Position = uMVP * vec4(aPos, 1.0);
    }`;
  // aTint=1 表示侧边纯色材质（取 uBorderColor），0 表示正面截图贴图。
  const FS = `
    precision mediump float;
    uniform sampler2D uTex;
    uniform vec3 uBorder;
    uniform float uAlpha;
    varying vec2 vUV;
    varying float vLight;
    void main() {
      vec4 c = texture2D(uTex, vec2(vUV.x, 1.0 - vUV.y));
      gl_FragColor = vec4(c.rgb * vLight, uAlpha);
    }`;
  const FS_TINT = `
    precision mediump float;
    uniform vec3 uBorder;
    uniform float uAlpha;
    varying vec2 vUV;
    varying float vLight;
    void main() {
      gl_FragColor = vec4(uBorder * vLight, uAlpha);
    }`;

  function mat4Identity() {
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  }
  function mat4Mul(a, b) {
    const o = new Array(16);
    for (let c = 0; c < 4; c++)
      for (let r = 0; r < 4; r++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
        o[c * 4 + r] = s;
      }
    return o;
  }
  function mat4RotateX(a) {
    const c = Math.cos(a), s = Math.sin(a);
    return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
  }
  function mat4RotateY(a) {
    const c = Math.cos(a), s = Math.sin(a);
    return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
  }
  function mat4Translate(x, y, z) {
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
  }
  function mat4Perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    const nf = 1 / (near - far);
    return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
  }
  function mat3FromMat4(m) {
    return [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
  }

  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const msg = gl.getShaderInfoLog(sh) || 'shader compile failed';
      gl.deleteShader(sh);
      throw new Error(msg);
    }
    return sh;
  }

  function create(canvas, opts = {}) {
    const api = {
      supported: false,
      setGeometry: () => {},
      setMaterial: () => {},
      setImage: () => {},
      rotate: () => {},
      zoom: () => {},
      reset: () => {},
      resize: () => {},
      destroy: () => {},
    };
    if (!canvas || typeof canvas.getContext !== 'function') return api;
    let gl = null;
    try {
      gl = canvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: false }) ||
        canvas.getContext('experimental-webgl', { alpha: true, antialias: true });
    } catch (_) {
      return api;
    }
    if (!gl) return api;

    function link(fsSource) {
      const vs = compile(gl, gl.VERTEX_SHADER, VS);
      const fs = compile(gl, gl.FRAGMENT_SHADER, fsSource);
      const p = gl.createProgram();
      gl.attachShader(p, vs);
      gl.attachShader(p, fs);
      // 固定 attribute 槽位，让两个 program 共用同一组顶点缓冲绑定
      gl.bindAttribLocation(p, 0, 'aPos');
      gl.bindAttribLocation(p, 1, 'aNormal');
      gl.bindAttribLocation(p, 2, 'aUV');
      gl.linkProgram(p);
      const ok = gl.getProgramParameter(p, gl.LINK_STATUS);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!ok) throw new Error(gl.getProgramInfoLog(p) || 'link failed');
      return p;
    }
    let programTex;
    let programTint;
    try {
      programTex = link(FS);
      programTint = link(FS_TINT);
    } catch (_) {
      return api;
    }

    function locationsOf(p) {
      return {
        pos: gl.getAttribLocation(p, 'aPos'),
        normal: gl.getAttribLocation(p, 'aNormal'),
        uv: gl.getAttribLocation(p, 'aUV'),
        mvp: gl.getUniformLocation(p, 'uMVP'),
        normalMat: gl.getUniformLocation(p, 'uNormal'),
        tex: gl.getUniformLocation(p, 'uTex'),
        border: gl.getUniformLocation(p, 'uBorder'),
        alpha: gl.getUniformLocation(p, 'uAlpha'),
      };
    }
    const locTex = locationsOf(programTex);
    const locTint = locationsOf(programTint);
    const buffers = {
      pos: gl.createBuffer(),
      normal: gl.createBuffer(),
      uv: gl.createBuffer(),
      index: gl.createBuffer(),
    };
    const texture = gl.createTexture();
    let draws = []; // [{ count, offset, tinted }]
    let count = 0;
    let rotX = -0.12;
    let rotY = 0.35;
    let distance = 3.2;
    let disposed = false;
    let imageReady = false;
    let borderColor = [0.53, 0.57, 0.65];
    let alpha = 1;
    const listeners = [];

    function bindArray(buffer, data, attrib, size) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(attrib);
      gl.vertexAttribPointer(attrib, size, gl.FLOAT, false, 0, 0);
    }

    function hexToRgb(value, fallback) {
      const m = /^#?([0-9a-f]{6})$/i.exec(String(value || '').trim());
      if (!m) return fallback;
      const n = parseInt(m[1], 16);
      return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    }

    function draw() {
      if (disposed) return;
      const w = canvas.width || 1;
      const h = canvas.height || 1;
      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      if (!count) return;
      if (alpha < 1) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      } else {
        gl.disable(gl.BLEND);
      }
      gl.enable(gl.DEPTH_TEST);
      const model = mat4Mul(mat4RotateY(rotY), mat4RotateX(rotX));
      const view = mat4Translate(0, 0, -distance);
      const proj = mat4Perspective(Math.PI / 4, w / h, 0.1, 100);
      const mvp = new Float32Array(mat4Mul(proj, mat4Mul(view, model)));
      const normalMat = new Float32Array(mat3FromMat4(model));
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.index);
      for (const seg of draws) {
        const tinted = !!seg.tinted;
        const p = tinted ? programTint : programTex;
        const loc = tinted ? locTint : locTex;
        gl.useProgram(p);
        gl.uniformMatrix4fv(loc.mvp, false, mvp);
        gl.uniformMatrix3fv(loc.normalMat, false, normalMat);
        gl.uniform3fv(loc.border, borderColor);
        gl.uniform1f(loc.alpha, alpha);
        if (!tinted) gl.uniform1i(loc.tex, 0);
        gl.drawElements(gl.TRIANGLES, seg.count, gl.UNSIGNED_SHORT, seg.offset * 2);
      }
    }

    function on(target, name, fn, options) {
      target.addEventListener(name, fn, options);
      listeners.push(() => target.removeEventListener(name, fn, options));
    }

    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    on(canvas, 'pointerdown', (e) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      if (canvas.setPointerCapture) canvas.setPointerCapture(e.pointerId);
    });
    on(canvas, 'pointermove', (e) => {
      if (!dragging) return;
      api.rotate((e.clientX - lastX) * 0.012, (e.clientY - lastY) * 0.012);
      lastX = e.clientX;
      lastY = e.clientY;
    });
    const stop = () => {
      dragging = false;
    };
    on(canvas, 'pointerup', stop);
    on(canvas, 'pointercancel', stop);
    on(canvas, 'wheel', (e) => {
      e.preventDefault();
      api.zoom(e.deltaY > 0 ? 1 : -1);
    }, { passive: false });

    api.supported = true;
    api.setGeometry = (g) => {
      if (!g || !Array.isArray(g.positions)) return;
      // 用固定槽位（与 link 的 bindAttribLocation 对齐）
      bindArray(buffers.pos, g.positions, 0, 3);
      bindArray(buffers.normal, g.normals, 1, 3);
      bindArray(buffers.uv, g.uvs, 2, 2);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.index);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(g.indices), gl.STATIC_DRAW);
      count = g.indices.length;
      // 按材质分组拆成多个绘制段；无分组时整段贴截图
      if (Array.isArray(g.groups) && g.groups.length) {
        draws = g.groups
          .filter((grp) => grp.count > 0)
          .map((grp) => ({ offset: grp.start, count: grp.count, tinted: grp.material === 1 }));
      } else {
        draws = [{ offset: 0, count: g.indices.length, tinted: false }];
      }
      draw();
    };
    api.setMaterial = (mat) => {
      if (!mat || typeof mat !== 'object') return;
      borderColor = hexToRgb(mat.borderColor, borderColor);
      alpha = mat.transparent === true
        ? Math.max(0.1, Math.min(1, Number(mat.opacity ?? 0.6) || 0.6))
        : 1;
      draw();
    };
    api.setImage = (url) => {
      if (!url) return;
      imageReady = false;
      const img = new Image();
      img.onload = () => {
        if (disposed) return;
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        imageReady = true;
        draw();
      };
      img.onerror = () => {
        imageReady = false;
        draw();
      };
      img.src = url;
    };
    api.rotate = (dx, dy) => {
      rotY += dx;
      rotX = Math.max(-1.4, Math.min(1.4, rotX + dy));
      draw();
    };
    api.zoom = (step) => {
      distance = Math.max(1.4, Math.min(8, distance + step * 0.2));
      draw();
    };
    api.reset = () => {
      rotX = -0.12;
      rotY = 0.35;
      distance = 3.2;
      draw();
    };
    api.resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      draw();
    };
    api.destroy = () => {
      disposed = true;
      listeners.forEach((off) => off());
      listeners.length = 0;
      try {
        gl.deleteTexture(texture);
        Object.values(buffers).forEach((b) => gl.deleteBuffer(b));
        gl.deleteProgram(programTex);
        gl.deleteProgram(programTint);
      } catch (_) {
        /* 清理失败不影响关闭 */
      }
    };
    api.resize();
    if (opts.geometry) api.setGeometry(opts.geometry);
    if (opts.image) api.setImage(opts.image);
    return api;
  }

  window.MB_MODEL3D_VIEWER = Object.freeze({ create });
})();
