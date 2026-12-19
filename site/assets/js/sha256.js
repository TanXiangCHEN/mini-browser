/* 纯 JS 增量 SHA-256（FIPS 180-4）· 零依赖 · 不联网
 * 用途：宣传页下载卡「在本机核对安装包」——分块喂入文件字节，流式计算摘要。
 * 暴露：window.MBSha256.create() → { update(Uint8Array), digestHex() → string }
 */
(function (global) {
  'use strict';

  var K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  var H0 = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  function Sha256() {
    this.h = new Uint32Array(H0);
    this.w = new Uint32Array(64);
    this.buf = new Uint8Array(64);
    this.bufLen = 0;
    this.total = 0; // 已喂入的字节数（安全整数范围远超安装包体积）
    this.finished = false;
  }

  Sha256.prototype._compress = function (block, off) {
    var w = this.w;
    var h = this.h;
    var i;
    for (i = 0; i < 16; i++) {
      var j = off + i * 4;
      w[i] = (block[j] << 24) | (block[j + 1] << 16) | (block[j + 2] << 8) | block[j + 3];
    }
    for (i = 16; i < 64; i++) {
      var x = w[i - 15];
      var y = w[i - 2];
      var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    var a = h[0];
    var b = h[1];
    var c = h[2];
    var d = h[3];
    var e = h[4];
    var f = h[5];
    var g = h[6];
    var hh = h[7];
    for (i = 0; i < 64; i++) {
      var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      var ch = (e & f) ^ (~e & g);
      var t1 = (hh + S1 + ch + K[i] + w[i]) | 0;
      var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      var maj = (a & b) ^ (a & c) ^ (b & c);
      var t2 = (S0 + maj) | 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h[0] = (h[0] + a) | 0;
    h[1] = (h[1] + b) | 0;
    h[2] = (h[2] + c) | 0;
    h[3] = (h[3] + d) | 0;
    h[4] = (h[4] + e) | 0;
    h[5] = (h[5] + f) | 0;
    h[6] = (h[6] + g) | 0;
    h[7] = (h[7] + hh) | 0;
  };

  Sha256.prototype.update = function (data) {
    if (this.finished) throw new Error('digest already called');
    if (!(data instanceof Uint8Array)) data = new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength);
    var len = data.length;
    var pos = 0;
    this.total += len;
    if (this.bufLen > 0) {
      var need = 64 - this.bufLen;
      var take = Math.min(need, len);
      this.buf.set(data.subarray(0, take), this.bufLen);
      this.bufLen += take;
      pos += take;
      if (this.bufLen === 64) {
        this._compress(this.buf, 0);
        this.bufLen = 0;
      }
    }
    while (pos + 64 <= len) {
      this._compress(data, pos);
      pos += 64;
    }
    if (pos < len) {
      this.buf.set(data.subarray(pos), 0);
      this.bufLen = len - pos;
    }
    return this;
  };

  Sha256.prototype.digestHex = function () {
    if (this.finished) throw new Error('digest already called');
    this.finished = true;
    var total = this.total;
    // 位长度（64 位大端）：hi = floor(total*8 / 2^32)，lo = (total*8) mod 2^32
    var bitHi = Math.floor(total / 0x20000000) >>> 0;
    var bitLo = (total % 0x20000000) * 8;
    var pad = new Uint8Array(128);
    pad.set(this.buf.subarray(0, this.bufLen), 0);
    pad[this.bufLen] = 0x80;
    var padLen = this.bufLen + 1 + 8 <= 64 ? 64 : 128;
    var l = padLen - 8;
    pad[l] = (bitHi >>> 24) & 0xff;
    pad[l + 1] = (bitHi >>> 16) & 0xff;
    pad[l + 2] = (bitHi >>> 8) & 0xff;
    pad[l + 3] = bitHi & 0xff;
    pad[l + 4] = (bitLo >>> 24) & 0xff;
    pad[l + 5] = (bitLo >>> 16) & 0xff;
    pad[l + 6] = (bitLo >>> 8) & 0xff;
    pad[l + 7] = bitLo & 0xff;
    this._compress(pad, 0);
    if (padLen === 128) this._compress(pad, 64);
    var out = '';
    for (var i = 0; i < 8; i++) {
      var v = this.h[i] >>> 0;
      out += ('00000000' + v.toString(16)).slice(-8);
    }
    return out;
  };

  global.MBSha256 = {
    create: function () {
      return new Sha256();
    },
  };
})(typeof window !== 'undefined' ? window : this);
