import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  createAutoProxyDiscovery,
  createAutoProxyController,
} from '../electron/proxy/auto-config.mjs';

class FakeSocket extends EventEmitter {
  written: Buffer[] = [];
  destroyed = false;
  onWrite: ((data: Buffer, socket: FakeSocket) => void) | null = null;

  connect() {
    setImmediate(() => this.emit('connect'));
    return this;
  }

  write(data: Buffer | string) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    this.written.push(buf);
    setImmediate(() => this.onWrite?.(buf, this));
    return true;
  }

  destroy() {
    this.destroyed = true;
    this.emit('close');
  }
}

function fakeNet(onWrite: (data: Buffer, socket: FakeSocket) => void) {
  return {
    connect() {
      const s = new FakeSocket();
      s.onWrite = onWrite;
      return s.connect();
    },
  };
}

const fakeTls = {
  connect() {
    const e = new EventEmitter() as EventEmitter & { destroy: () => void };
    e.destroy = () => {};
    setImmediate(() => e.emit('secureConnect'));
    return e;
  },
};

const discoveryFor = (netImpl: unknown) =>
  createAutoProxyDiscovery({
    netImpl: netImpl as never,
    tlsImpl: fakeTls as never,
    ports: [7890],
    hosts: ['127.0.0.1'],
    timeoutMs: 200,
    env: {},
  });

describe('自动代理发现', () => {
  it('HTTP CONNECT + TLS 握手成功 → 选中本机代理', async () => {
    const netImpl = fakeNet((data, socket) => {
      if (data.toString().startsWith('CONNECT '))
        socket.emit('data', Buffer.from('HTTP/1.1 200 Connection Established\r\n\r\n'));
    });
    const result = await discoveryFor(netImpl).discover({ target: 'www.tripo3d.ai' });
    expect(result.ok).toBe(true);
    expect(result.targetHost).toBe('www.tripo3d.ai');
    expect(result.candidates[0].url).toBe('http://127.0.0.1:7890');
  });

  it('SOCKS5 握手 + 远端域名连接成功 → 选中 socks5 代理', async () => {
    const netImpl = fakeNet((data, socket) => {
      if (data.length === 3 && data[0] === 0x05) socket.emit('data', Buffer.from([0x05, 0x00]));
      else if (data[0] === 0x05 && data[3] === 0x03)
        socket.emit('data', Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
    });
    const result = await discoveryFor(netImpl).discover({ target: 'www.tripo3d.ai' });
    expect(result.ok).toBe(true);
    expect(result.candidates[0].url).toBe('socks5://127.0.0.1:7890');
  });

  it('需要认证的代理被识别并拒绝自动配置', async () => {
    const netImpl = fakeNet((data, socket) => {
      if (data.toString().startsWith('CONNECT '))
        socket.emit('data', Buffer.from('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'));
    });
    const result = await discoveryFor(netImpl).discover({ target: 'www.tripo3d.ai' });
    expect(result.ok).toBe(false);
    expect(result.authRequired).toBe(true);
  });

  it('目标域名无效时直接失败，不扫描任何端口', async () => {
    const result = await discoveryFor(fakeNet(() => {})).discover({ target: 'not a domain' });
    expect(result.ok).toBe(false);
    expect(result.scanned).toBe(0);
  });
});

describe('自动代理控制器', () => {
  it('验证通过后写入代理与目标域名，复用 applyProxy 生效', async () => {
    let auto = { enabled: false, target: '', proxyUrl: '', lastGoodAt: 0 };
    const writeExtraHosts = vi.fn();
    const writeProxySetting = vi.fn();
    const writeAutoProxy = vi.fn((v: typeof auto) => {
      auto = { ...auto, ...v };
    });
    const applyProxy = vi.fn(async () => ({ mode: 'split' }));
    const controller = createAutoProxyController({
      discovery: {
        discover: vi.fn(async () => ({
          ok: true,
          targetHost: 'www.tripo3d.ai',
          candidates: [{ ok: true, url: 'http://127.0.0.1:7890', latencyMs: 12 }],
          scanned: 1,
        })),
      } as never,
      stateStore: {
        readAutoProxy: () => auto,
        writeAutoProxy,
        readExtraHosts: () => ['github.com'],
        writeExtraHosts,
        writeProxySetting,
      } as never,
      applyProxy: applyProxy as never,
      now: () => 123,
    });

    const result = await controller.run({
      target: 'WWW.Tripo3D.ai',
      extraHosts: 'a.com, b.com',
      enabled: true,
    });

    expect(result.ok).toBe(true);
    expect(result.proxyUrl).toBe('http://127.0.0.1:7890');
    expect(writeProxySetting).toHaveBeenCalledWith('http://127.0.0.1:7890');
    expect(writeExtraHosts).toHaveBeenCalledWith([
      'a.com',
      'b.com',
      'github.com',
      'holymolly.ai',
      'www.tripo3d.ai',
    ]);
    expect(writeAutoProxy).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true, target: 'www.tripo3d.ai', lastGoodAt: 123 }),
    );
    expect(applyProxy).toHaveBeenCalledWith('http://127.0.0.1:7890', true);
  });

  it('启动时仅在已开启自动配置时重新探测', async () => {
    const discover = vi.fn(async () => ({ ok: false, error: 'none', candidates: [], scanned: 1 }));
    const controller = createAutoProxyController({
      discovery: { discover } as never,
      stateStore: {
        readAutoProxy: () => ({
          enabled: false,
          target: 'example.com',
          proxyUrl: '',
          lastGoodAt: 0,
        }),
      } as never,
      applyProxy: (async () => ({ mode: 'system' })) as never,
    });
    expect(await controller.restoreOnStart()).toBeNull();
    expect(discover).not.toHaveBeenCalled();
  });
});
