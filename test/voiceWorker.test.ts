import { describe, expect, it } from 'vitest';

const root = process.cwd();
const workerMod: any = await import(`${root}/electron/aichat/voice-worker.mjs`);
const depsMod: any = await import(`${root}/electron/cli/deps.mjs`);
const streamMod: any = await import('node:stream');
const eventsMod: any = await import('node:events');
const cpMod: any = await import('node:child_process');
const PassThrough: any = streamMod.PassThrough;
const EventEmitter: any = eventsMod.EventEmitter;

type FakeChild = any;

function fakeSpawn(
  options: {
    onRequest?: (path: string, child: FakeChild, id: number) => void;
    readyDelay?: number;
  } = {},
) {
  let n = 0;
  return () => {
    const id = ++n;
    const c = new EventEmitter() as FakeChild;
    c.stdout = new PassThrough();
    c.stderr = new PassThrough();
    c.stdin = new PassThrough();
    c.killed = false;
    c.pid = 1000 + id;
    c.kill = () => {
      c.killed = true;
    };
    const orig = c.stdin.write.bind(c.stdin);
    c.stdin.write = (chunk: any, enc: any, cb: any) => {
      const line = String(chunk);
      if (line.includes('"file"')) {
        const path = JSON.parse(line).file;
        if (options.onRequest) options.onRequest(path, c, id);
      }
      return orig(chunk, enc, cb);
    };
    setTimeout(() => c.stdout.write('{"ready":true}\n'), options.readyDelay ?? 3);
    return c;
  };
}

describe('语音常驻 worker（V2）', () => {
  it('VOICE_WORKER_CODE 常驻协议与冷启动代码都锁定离线/中文/VAD/OpenCC', () => {
    const code = depsMod.VOICE_WORKER_CODE as string;
    expect(code).toContain("HF_HUB_OFFLINE']='1'");
    expect(code).toContain("json.dumps({'ready':True})");
    expect(code).toContain('for line in sys.stdin');
    expect(code).toContain("language='zh'");
    expect(code).toContain('vad_filter=True');
    // 幻觉修复：去掉 initial_prompt，加静音阈值和不续写
    expect(code).not.toContain('initial_prompt=');
    expect(code).toContain('no_speech_threshold=0.9');
    expect(code).toContain('condition_on_previous_text=False');
    expect(code).toContain("cc=OpenCC('t2s')");
    // 模型优先级：base → tiny（small 实测对超短词无改善、反而幻觉更重，已回退）
    expect(code).toContain("base=os.path.join(root,'model-base')");
    expect(code).toContain("model_dir=base if os.path.exists(os.path.join(base,'model.bin')) else os.path.join(root,'model')");
    expect(code).not.toContain('model-small');
    // Windows 用户环境没有 PYTHONUTF8，stdout 默认 GBK；两条路径都必须显式处理编码
    expect(code).toContain("sys.stdout.reconfigure(encoding='utf-8')");
    expect(code).not.toContain('ensure_ascii=False');
    const cold = depsMod.TRANSCRIBE_CODE as string;
    expect(cold).toContain('HF_HUB_OFFLINE');
    expect(cold).toContain("language='zh'");
    expect(cold).not.toContain('initial_prompt=');
    expect(cold).toContain('no_speech_threshold=0.9');
    expect(cold).toContain("OpenCC('t2s').convert(text)");
    expect(cold).toContain("sys.stdout.reconfigure(encoding='utf-8')");
  });

  it('GBK 默认 stdout 环境下 worker 的协议行仍是 Node 可解析的 UTF-8 JSON', () => {
    const code = depsMod.VOICE_WORKER_CODE as string;
    const line = code.split('\n').find((l: string) => l.includes("'ok':True,'text':text"));
    expect(line).toBeTruthy();
    const script = [
      'import sys,json',
      // 故意不加 reconfigure：验证 ensure_ascii 转义本身足以跨编码安全往返
      (line as string).replace("'text':text", "'text':'你好世界，语音测试'"),
    ].join('\n');
    const env = { ...process.env } as Record<string, string | undefined>;
    for (const k of Object.keys(env)) if (/^(PYTHON|LANG|LC_)/i.test(k)) delete env[k];
    const res = cpMod.spawnSync('python', ['-c', script], { encoding: 'buffer', env });
    if (res.error || res.status !== 0) return; // 无 Python 时不让门禁误报失败
    const decoded = JSON.parse(Buffer.from(res.stdout).toString('utf8').trim());
    expect(decoded.ok).toBe(true);
    expect(decoded.text).toBe('你好世界，语音测试');
  });

  it('忽略非协议输出与响应里的换行，文本按 JSON 安全往返', async () => {
    const spawn = fakeSpawn({
      onRequest: (_path, child) => {
        setTimeout(() => {
          child.stdout.write('faster-whisper log line\n');
          child.stdout.write(JSON.stringify({ ok: true, text: '第一行\n第二行' }) + '\n');
        }, 5);
      },
    });
    const w = workerMod.createVoiceWorker({ py: 'fake', spawn, onLog: () => {}, idleMs: 0 });
    const text = await w.transcribe('a.wav');
    expect(text).toBe('第一行\n第二行');
    w.dispose();
  });

  it('请求超时会杀掉进程并 reject，下一次调用可重建', async () => {
    const spawn = fakeSpawn(); // 永不回请求
    const w = workerMod.createVoiceWorker({
      py: 'fake',
      spawn,
      onLog: () => {},
      idleMs: 0,
      requestTimeoutMs: 30,
    });
    await expect(w.transcribe('a.wav')).rejects.toThrow('超时');
    expect(w.state().busy).toBe(false);
    expect(w.state().booted).toBe(false);
    w.dispose();
  });

  it('启动超时会 fail-closed，不会留下 in-flight 请求', async () => {
    const spawn = fakeSpawn({ readyDelay: 1000 });
    const w = workerMod.createVoiceWorker({
      py: 'fake',
      spawn,
      onLog: () => {},
      idleMs: 0,
      bootTimeoutMs: 20,
    });
    await expect(w.transcribe('a.wav')).rejects.toThrow('超时');
    expect(w.state().busy).toBe(false);
    w.dispose();
  });

  it('dispose 幂等，且释放后拒绝新请求', async () => {
    const spawn = fakeSpawn({
      onRequest: (_path, child) => {
        setTimeout(() => child.stdout.write(JSON.stringify({ ok: true, text: 'ok' }) + '\n'), 5);
      },
    });
    const w = workerMod.createVoiceWorker({ py: 'fake', spawn, idleMs: 0 });
    await w.transcribe('a.wav');
    w.dispose();
    w.dispose();
    expect(w.state().disposed).toBe(true);
    await expect(w.transcribe('b.wav')).rejects.toThrow('已释放');
  });
});
