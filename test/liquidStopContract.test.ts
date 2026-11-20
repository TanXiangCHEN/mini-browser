import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * 起始页粒子动画的停转契约（回归护栏）。
 *
 * 背景：frame() 只在下一帧看到 S.host.hidden 才 stop()，因此切标签后
 * running() 会短暂为 true。真机 16ms 内就停、无 CPU 空转，但时序型
 * 断言（perf:e2e 的「切到网页标签后动画自行停转」）会间歇性失败。
 *
 * 修法：__liquid 暴露 stop()，syncStage 在离开起始页时显式调用。
 * 这组断言锁住两处接线，避免以后被删掉后 flake 复发。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const liquid = readFileSync(join(ROOT, "liquid-start.js"), "utf8");
const app = readFileSync(join(ROOT, "app.js"), "utf8");

function syncStageBody(): string {
  const start = app.indexOf("function syncStage()");
  expect(start).toBeGreaterThan(-1);
  // 取到下一个顶层函数声明为止
  const rest = app.slice(start + 10);
  const nextFn = rest.indexOf("\nfunction ");
  return app.slice(start, start + 10 + (nextFn === -1 ? rest.length : nextFn));
}

describe("起始页动画停转契约", () => {
  it("__liquid 对外暴露幂等的 stop()", () => {
    expect(liquid).toMatch(/stop:\s*stop,/);
    // stop 本身必须幂等：无 raf 时也安全
    expect(liquid).toMatch(/function stop\(\)\s*\{[^}]*S\.raf = 0;/);
  });

  it("frame() 仍保留 host.hidden 的兜底停转", () => {
    expect(liquid).toMatch(/S\.host\s*&&\s*S\.host\.hidden\)\s*\{\s*S\.last = now;\s*stop\(\);/);
  });

  it("syncStage 离开起始页时先显式停转", () => {
    const body = syncStageBody();
    const stopIdx = body.indexOf("window.__liquid.stop");
    const isStartIdx = body.indexOf("const isStart");
    expect(isStartIdx).toBeGreaterThan(-1);
    expect(stopIdx).toBeGreaterThan(isStartIdx);
    // 必须是「非起始页」分支才停，不能把起始页也停掉
    expect(body).toMatch(/if \(!isStart && window\.__liquid && window\.__liquid\.stop\)/);
  });

  it("三条分支都仍在起始页时恢复动画", () => {
    const body = syncStageBody();
    const resumes = body.match(/window\.resumeLiquid\(\)/g) || [];
    // ELECTRON 与网页 iframe 两条路径各一处；Kernel 分支走 remoteKernel.show(false)
    expect(resumes.length).toBe(2);
    // Kernel 分支走 remoteKernel.show(false)，由 visibility 事件恢复
    expect(body).toMatch(/window\.remoteKernel\.show\(false\)/);
  });
});
