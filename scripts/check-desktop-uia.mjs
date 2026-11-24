/**
 * 桌面执行层 · UIA 桥与安全边界自检（不需要打开任何应用）
 *
 * 覆盖：协议握手、窗口枚举、允许清单、危险动作拦截、快照结构。
 * 记事本的真实闭环在 check-desktop-notepad.mjs，这里只做基础设施与防线。
 *
 * 用法：npm run desktop:uia
 */
import assert from 'node:assert/strict';
import {
  APP_ALLOWLIST,
  assertAllowedWindow,
  assertSafeControl,
  createUiaClient,
} from '../electron/desktop/uia-client.mjs';

async function main() {
  console.log('[desktop:uia] UIA 桥协议与安全边界');
  if (process.platform !== 'win32') {
    console.log('  跳过：桌面执行层仅支持 Windows');
    return;
  }
  const client = createUiaClient({ onLog: (m) => console.log('    [uia] ' + m) });
  try {
    // ① 协议层
    const ping = await client.ping();
    assert.equal(ping.pong, true);
    assert.match(String(ping.psVersion), /^\d+\./, '应回报 PowerShell 版本');
    console.log('  ✓ 握手：PowerShell ' + ping.psVersion);

    const { count, windows } = await client.windows();
    assert.ok(count > 0, '应至少枚举到一个顶层窗口');
    assert.ok(Array.isArray(windows), 'windows 必须是数组（不能被单元素展开成对象）');
    const fields = new Set(windows.flatMap((w) => Object.keys(w)));
    for (const key of ['pid', 'className', 'name', 'hwnd']) {
      assert.ok(fields.has(key), '窗口项应包含字段 ' + key);
    }
    console.log('  ✓ 窗口枚举：' + count + ' 个顶层窗口，字段完整');

    // ② 允许清单：未列出的窗口必须拒绝
    assert.throws(
      () => assertAllowedWindow({ className: 'Qt51514QWindowIcon' }),
      /不在允许清单内/,
      'Qt 自绘窗口（如微信）必须被拒绝',
    );
    assert.throws(
      () => assertAllowedWindow({}),
      /必须显式指定窗口 className/,
      '不允许省略 className',
    );
    assert.throws(() => assertAllowedWindow(null), /必须显式指定窗口 className/);
    for (const key of Object.keys(APP_ALLOWLIST)) {
      assert.doesNotThrow(() => assertAllowedWindow({ className: APP_ALLOWLIST[key].className }));
    }
    console.log(
      '  ✓ 允许清单：' + Object.keys(APP_ALLOWLIST).length + ' 个应用放行，未列出的一律拒绝',
    );

    // ②b G-02 反向测试：hwnd 不能再绕过类名校验
    //    核心漏洞：正整数 hwnd 曾直接 return，不校验句柄对应窗口的类名。
    assert.throws(
      () => assertAllowedWindow({ hwnd: 12345 }),
      /hwnd 必须搭配 className/,
      '裸 hwnd（无 className）必须拒绝，防止伪造句柄绕过允许清单',
    );
    assert.throws(
      () => assertAllowedWindow({ hwnd: 12345, className: 'Qt51514QWindowIcon' }),
      /不在允许清单内/,
      'hwnd + 未授权类名必须拒绝',
    );
    for (const bad of [0, -1, 1.5, 'abc', Number.MAX_SAFE_INTEGER + 1, '0x10']) {
      assert.throws(
        () => assertAllowedWindow({ hwnd: bad, className: 'Notepad' }),
        /hwnd 必须是正整数/,
        '非法 hwnd 必须拒绝：' + String(bad),
      );
    }
    assert.doesNotThrow(
      () => assertAllowedWindow({ hwnd: 12345, className: 'Notepad' }),
      '合法 hwnd + 允许类名应放行（双绑定）',
    );
    console.log('  ✓ G-02 反向：裸 hwnd / 错类名 / 非法句柄值一律拒绝，合法双绑定放行');

    // ③ 危险动作：按控件名拦截
    for (const bad of ['删除', 'Delete', '格式化', '清空回收站', 'Shutdown']) {
      assert.throws(() => assertSafeControl({ name: bad }), /危险动作/, '应拦截：' + bad);
    }
    assert.doesNotThrow(() => assertSafeControl({ name: '保存' }));
    assert.doesNotThrow(() => assertSafeControl({ controlType: 'Document' }));
    console.log('  ✓ 危险动作：删除 / 格式化 / 清空 / 关机类控件名一律拒绝');

    // ④ 越权调用：业务方法内部也会再校验一次（不只依赖调用方）
    // 同步抛错：assert.rejects 只接受返回 Promise 的工厂，这里必须用 throws
    assert.throws(
      () => client.snapshot({ className: 'Qt51514QWindowIcon' }),
      /不在允许清单内/,
      'snapshot 对未授权窗口应直接拒绝，不发起 RPC',
    );
    console.log('  ✓ 越权防护：业务方法自身校验，未授权窗口不发起 RPC');

    // ④b G-02：paste 必须有已授权目标，raw 默认不可达，正文不写日志
    //    这些是同步抛错（assertAllowedWindow 在发 RPC 前），不需要真实窗口。
    assert.throws(
      () => client.paste(),
      /必须显式指定窗口 className/,
      'paste 不允许无窗口的全局粘贴',
    );
    assert.throws(
      () => client.paste({ className: 'Qt51514QWindowIcon' }),
      /不在允许清单内/,
      'paste 对未授权窗口应拒绝',
    );
    assert.equal(client.raw, undefined, 'raw 原始调用默认不暴露，防止绕过允许清单');

    // 敏感值/正文不写日志：错误路径的 Error 消息与日志都不应出现正文原文
    const seenLogs = [];
    const guarded = createUiaClient({ onLog: (m) => seenLogs.push(String(m)) });
    try {
      const secretText = '机密正文不要外泄123';
      let typeErr, safeErr;
      try {
        guarded.type({ className: 'Notepad' }, secretText + '+');
      } catch (e) {
        typeErr = String(e?.message || e);
      }
      try {
        guarded.setValue({ className: 'Notepad' }, { name: '删除' + secretText }, 'x');
      } catch (e) {
        safeErr = String(e?.message || e);
      }
      assert.match(typeErr || '', /SendKeys/);
      assert.match(safeErr || '', /危险动作/);
      assert.ok(!(typeErr || '').includes(secretText), 'type 错误不得回显正文原文');
      assert.ok(!(safeErr || '').includes(secretText), '控件名错误不得回显正文原文');
      assert.ok(!seenLogs.join('\n').includes(secretText), '正文不得出现在日志中');
    } finally {
      await guarded.close();
    }

    // allowRaw 显式开启后 raw 才可用（自检/协议调试场景）
    const rawClient = createUiaClient({ allowRaw: true });
    try {
      assert.equal(typeof rawClient.raw, 'function', 'allowRaw:true 时 raw 应可用');
    } finally {
      await rawClient.close();
    }
    console.log('  ✓ G-02 paste/raw/日志：全局粘贴拒绝 / raw 默认关闭 / 正文不写日志');

    // ⑤ 不存在的窗口：应给出明确错误而不是挂住
    const t0 = Date.now();
    await assert.rejects(
      () => client.snapshot({ className: 'Notepad', name: '这个标题不可能存在-自检' }),
      /window not found/,
      '找不到窗口应明确报错',
    );
    assert.ok(Date.now() - t0 < 5000, '失败应快速返回，不能等到超时');
    console.log('  ✓ 失败快速返回：找不到窗口 < 5s 明确报错');

    console.log('\n[desktop:uia] 全部通过 — 协议 / 枚举 / 允许清单 / 危险拦截 / 越权防护');
  } finally {
    await client.close();
  }
}

void main().catch((e) => {
  console.error('[desktop:uia] 失败：' + (e?.stack || e));
  process.exitCode = 1;
});
