/**
 * AI 驾驶模式端到端自检（npm run agent:e2e）。
 *
 * 验证的是「AI 能不能被安全地驾驶浏览器」这条链：
 *   令牌鉴权 → 动作字典自助发现 → 批量动作 → 元素编号 →
 *   人话时间线 → 网页内 HUD → 用户接管即暂停 → 关闭后端口真的停听。
 *
 * 原在 main.mjs 内，2026-11-25 迁出。文案保持不变：
 * `scripts/check-agent.mjs` 读 PASS/FAIL 关键字，且依赖 throw 触发退出码非零。
 */
export async function agentE2E({ agent, wc }) {
  const log = (m) => console.log(`[agent-e2e] ${m}`);
  let failed = 0;
  const check = (name, ok, extra = "") => {
    log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? " · " + extra : ""}`);
    if (!ok) failed += 1;
  };
  let st = null;
  try {
    // 前面的自检可能把视图导航到离线拦截页，先回到本地 fixture
    const fixture = process.env.OMNIBOX_AGENT_E2E_URL || process.env.OMNIBOX_SELFTEST_URL || "";
    if (fixture) {
      await wc.loadURL(fixture).catch(() => {});
      await new Promise((r) => {
        if (!wc.isLoading()) return r();
        const t = setTimeout(r, 8000);
        wc.once("did-stop-loading", () => {
          clearTimeout(t);
          r();
        });
      });
    }
    st = await agent.setEnabled(true);
    check(
      "模式开启并分配端口与令牌",
      st.enabled && st.port > 0 && st.token.length >= 32,
      `port=${st.port}`,
    );

    const base = st.baseUrl;
    const headers = { "X-MB-Agent-Token": st.token, "Content-Type": "application/json" };
    const noTok = await fetch(base + "/state");
    check("无令牌请求被拒绝", noTok.status === 401, `status=${noTok.status}`);
    const wrong = await fetch(base + "/state", { headers: { "X-MB-Agent-Token": "wrong-token" } });
    check("错误令牌被拒绝", wrong.status === 401);
    const helpRes = await fetch(base + "/help", { headers });
    const help = await helpRes.json();
    check(
      "动作字典可自助发现",
      helpRes.status === 200 && (help.actions?.length || 0) >= 15,
      `${help.actions?.length} 个动作`,
    );

    const actRes = await fetch(base + "/act", {
      method: "POST",
      headers,
      body: JSON.stringify({
        steps: [
          { action: "say", text: "我先看看这个页面上有什么" },
          { action: "plan", steps: ["打开页面", "点一下按钮", "输入文字"] },
          { action: "snapshot" },
          { action: "click", text: "演示按钮" },
          { action: "type", text: "演示输入框", value: "你好 AI" },
        ],
      }),
    });
    const acted = await actRes.json();
    check(
      "批量动作全部成功",
      actRes.status === 200 && acted.ok === true && acted.steps?.length === 5,
      `ok=${acted.ok} · ${acted.steps?.length} 步`,
    );
    // 批量现在是精简报文：每行 {a 动作名, t 人话, ok, r 数据类结果}。
    // 断言不放松：仍要求"元素被编号"（数据类动作必须带回结果主体），
    // 只是取值路径从 result.items 改为 r.items —— 这正是精简后该有的位置。
    const snapStep = acted.steps?.find((s) => s.a === "snapshot");
    const snapItems = snapStep?.r?.items?.length || 0;
    check("页面元素被编号", snapItems >= 2, `${snapItems} 项`);
    const clickStep = acted.steps?.find((s) => s.a === "click");
    check(
      "点击命中并把元素名写进人话",
      clickStep?.ok === 1 && /点击「/.test(clickStep.t || ""),
      clickStep?.t,
    );
    const typeStep = acted.steps?.find((s) => s.a === "type");
    check("输入命中且文案可读", typeStep?.ok === 1, typeStep?.t);

    // 目标位置：click 步骤必须带有归一化后的 rect（时间线据此画「点在哪」）
    const tg = agent.publicState().steps.find((s) => s.action === "click" && s.target);
    check(
      "点击步骤记录了目标位置（0-100 归一化）",
      !!tg &&
        Number.isFinite(tg.target.x) &&
        tg.target.x >= 0 &&
        tg.target.x <= 100 &&
        tg.target.y >= 0 &&
        tg.target.y <= 100,
      tg ? `x=${tg.target.x} y=${tg.target.y} ${tg.target.tag}` : "无",
    );

    const state = agent.publicState();
    check(
      "中文时间线已生成",
      state.steps.length >= 6 && state.steps.some((s) => /点击/.test(s.title)),
      `${state.steps.length} 条`,
    );
    check("任务清单已记录并推进", state.plan.length === 3 && state.plan.some((p) => p.done));

    const hudRaw = await wc.executeJavaScript(`(() => {
      if (!window.__mbAgentHud) return JSON.stringify({ has:false });
      const box = document.querySelector('div[style*="2147483647"]');
      return JSON.stringify({ has:true, text: box ? box.textContent : "" });
    })()`);
    const hud = JSON.parse(hudRaw);
    check(
      "网页内 HUD 已注入并显示人话",
      hud.has === true && /AI/.test(hud.text || ""),
      String(hud.text || "").slice(0, 48),
    );

    agent.setPaused(true);
    const pausedRes = await fetch(base + "/act", {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "say", text: "还能动吗" }),
    });
    check("用户接管后动作被暂停", pausedRes.status === 423, `status=${pausedRes.status}`);
    agent.setPaused(false);

    await agent.setEnabled(false);
    const after = agent.publicState();
    check("关闭后令牌清空且模式为关", after.enabled === false && after.token === "");
    const net = await import("node:net");
    const closed = await new Promise((resolve) => {
      const s = net.connect(st.port, "127.0.0.1");
      const done = (v) => {
        try {
          s.destroy();
        } catch {
          /* ignore */
        }
        resolve(v);
      };
      s.on("connect", () => done(false));
      s.on("error", () => done(true));
      setTimeout(() => done(true), 1500);
    });
    check("关闭后端口停止监听", closed === true);
  } catch (err) {
    log("异常：" + (err?.message || err));
    failed += 1;
  } finally {
    try {
      await agent.setEnabled(false);
    } catch {
      /* ignore */
    }
  }
  log(`结论：${failed === 0 ? "PASS" : "FAIL"}（${failed} 项未通过）`);
  if (failed) throw new Error("AI 驾驶模式端到端自检失败 " + failed + " 项");
}

/**
 * AI 驾驶模式的独立轻量入口（OMNIBOX_AGENT_E2E=1）。
 *
 * 为什么单独入口而不复用 selfTest：只测控制链路，不跑整套 UI 自检，
 * 也避免本地 fixture 被系统代理拦住。
 */
export async function agentStandaloneE2E({
  app,
  win,
  agent,
  ensureView,
  wcOf,
  layoutActiveView,
  session,
  setActiveTabId,
}) {
  const log = (m) => console.log(`[agent-e2e] ${m}`);
  try {
    if (win?.webContents?.isLoading()) {
      await Promise.race([
        new Promise((r) => win.webContents.once("did-finish-load", r)),
        new Promise((r) => setTimeout(r, 5000)),
      ]);
    }
    // 本地回环 fixture 不能被系统代理/TUN 带走（与 grabber e2e 同一处理）
    await session.fromPartition("persist:main").setProxy({ mode: "direct" });
    const fixture = process.env.OMNIBOX_AGENT_E2E_URL || "http://127.0.0.1/";
    const entry = ensureView("agent-e2e-tab", fixture);
    setActiveTabId("agent-e2e-tab");
    layoutActiveView();
    const wc = wcOf(entry);
    await wc.loadURL(fixture);
    await Promise.race([
      new Promise((r) => {
        if (!wc.isLoading()) return r();
        wc.once("did-stop-loading", r);
      }),
      new Promise((r) => setTimeout(r, 8000)),
    ]);
    log(`fixture 已加载：${wc.getURL()} · ${wc.getTitle()}`);
    await agentE2E({ agent, wc });
    app.exit(0);
  } catch (err) {
    log("结论：FAIL（" + (err?.message || err) + "）");
    app.exit(1);
  }
}
