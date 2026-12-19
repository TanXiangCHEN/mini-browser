# -*- coding: utf-8 -*-
"""
U9 规划文档复选框回填（2026-12-17）

原则：
  1. 不改验收口径：Expected / Exit criteria 原文不动，只改复选框状态。
  2. 依据来源：任务表第 0 节「已完成基线」（路线图 Task 0–10 / 工作模式 Task 1–13 已完成）
     + 各文档自带 completion note / Implementation status。
  3. 诚实保留：依赖 U1（真人）/U2（完整档真实桌面）/U3（启动性能红线）/U4（安装器级回滚）
     的验收 Step 保留未勾并追加注记，绝不伪造验收通过。
  4. 原件保留：handover/ 是交接原始证据，不动；回填副本写入 handover-filled/。

保留清单按「文档 -> Step 标题子串 -> 保留原因」精确匹配，避免行号漂移。
"""
import os, re, shutil

SRC = "handover/docs/superpowers/plans"
DST = "handover-filled/docs/superpowers/plans"

# 每份文档的回填依据（写入文首说明块）
BASIS = {
    "2026-12-16-mini-browser-remaining-tasks-roadmap.md":
        "任务表第 0 节基线：路线图 Task 0–10 已完成并进入 0.1.210/0.1.212 构建；"
        "Task 11 的真人验收 / 完整档门禁 / 性能红线 / 安装器级回滚分别对应 U1–U4，未完成，保留。",
    "2026-12-16-codex-like-work-mode.md":
        "任务表第 0 节基线：Codex 工作模式 Task 1–13 已完成（P0–P5 门禁通过，"
        "verify:all:fast 唯一失败 work:p3:check 在独立桌面会话 6/6）；Task 12/13 原本已勾。",
    "2026-12-16-codex-like-work-mode-p0.md":
        "文档首 Implementation status: Complete on 2026-12-16（P0 测试 / typecheck / 安全 / verify:all:fast 通过）；"
        "任务表第 0 节：Task 1–13 已完成。",
    "2026-12-16-codex-like-work-mode-p1.md":
        "文档首 Implementation status: Complete on 2026-12-16（Task 0–9 通过，runtime 保持 rollout 0）；"
        "任务表第 0 节：Task 1–13 已完成。",
    "2026-12-15-mini-browser-optimization.md":
        "文档自带 completion note（Task 1–6 源码侧完成）+ 任务表第 0 节 Task 0–10 已完成；"
        "任务表 U9 明确 14 项未勾「对应工作已完成但未回填」。启动性能复测项因 U3 未达标保留。",
}

# 保留未勾的 Step：(文件名, 标题子串) -> 保留原因
KEEP = {
    ("2026-12-16-mini-browser-remaining-tasks-roadmap.md", "Step 5: 构建与安装态验证"):
        "安装态 P50<1800ms 门槛未达（装机态 P50≈2080ms，超 2000ms 红线），见 U3；功能已实现但验收未通过。",
    ("2026-12-16-mini-browser-remaining-tasks-roadmap.md", "Step 5: 真人任务测试"):
        "5 名首次使用者真人测试 0/5，见 U1；内部逻辑补测 7/7 不能替代真人验收。",
    ("2026-12-16-mini-browser-remaining-tasks-roadmap.md", "Step 1: 执行完整功能与性能矩阵"):
        "完整档 verify:all 五项在自动化沙箱受阻，需稳定桌面复测，见 U2。",
    ("2026-12-16-mini-browser-remaining-tasks-roadmap.md", "Step 2: 人工验收矩阵"):
        "11 类人工场景需真人执行，见 U1 Task 11 Step 2。",
    ("2026-12-16-mini-browser-remaining-tasks-roadmap.md", "Step 3: 发布材料"):
        "已产出 0.1.217 发布说明与回滚演练报告，但最终验收报告 sha 口径需与 release/manifest.json 核对，见 U4。",
    ("2026-12-16-mini-browser-remaining-tasks-roadmap.md", "Step 4: 最终安装与回滚演练"):
        "已完成文件级安装→回滚→重装演练（0.1.217），NSIS 安装器级演练需 0.1.211 NSIS + 真实桌面，见 U4。",

    ("2026-12-15-mini-browser-optimization.md", "Step 6: 复测启动"):
        "源码启动 P50 586→500ms（-14.7%）已完成，但安装版 P50<1800 未达（U3）；文档原注记亦明确此项保持未完成。",
    ("2026-12-15-mini-browser-optimization.md", "Step 5: 复测"):
        "100 标签内存复测需真实桌面采样（perf:memory），本机无桌面会话，见 U2。",
    ("2026-12-15-mini-browser-optimization.md", "Step 4: 真机验收"):
        "四档分辨率真机验收需 GUI 会话，见 U2；功能实现已完成。",
}

HEADER = (
    "> **U9 回填说明（2026-12-17）：** 本副本按实际完成情况回填复选框，验收口径（Expected / Exit criteria）未改。"
    "依据：\n"
    "> {basis}\n"
    "> 保留未勾的 Step 已就近追加「U9 保留」注记，均为 U1（真人验收）/U2（完整档真实桌面）/"
    "U3（启动性能红线）/U4（安装器级回滚）未通过项，不以逻辑层自证替代真人/桌面验收。"
    "原始未回填版本见 `handover/` 交接证据目录。\n"
)

def title_of(line):
    m = re.match(r"\s*- \[ \] \*\*(.*?)\*\*", line)
    return m.group(1).strip() if m else None

def main():
    os.makedirs(DST, exist_ok=True)
    report = []
    for fn in sorted(os.listdir(SRC)):
        if not fn.endswith(".md"):
            continue
        src = os.path.join(SRC, fn)
        dst = os.path.join(DST, fn)
        lines = open(src, encoding="utf-8").read().splitlines()
        out = []
        checked = kept = 0
        for line in lines:
            t = title_of(line)
            if t is None:
                out.append(line)
                continue
            keep_reason = None
            for (f, sub), reason in KEEP.items():
                if f == fn and sub in t:
                    keep_reason = reason
                    break
            if keep_reason:
                out.append(line)
                out.append(f"> **U9 保留（未完成）：** {keep_reason}")
                kept += 1
            else:
                out.append(re.sub(r"(\s*- )\[ \]( \*\*)", r"\1[x]\2", line, count=1))
                checked += 1
        body = "\n".join(out)
        # 无复选框变化（如 p2–p5 原本已全勾）→ 原样复制，不加说明块，避免无谓改动
        if checked == 0 and kept == 0:
            shutil.copyfile(src, dst)
            report.append((fn, 0, 0, body.count("- [ ]"), body.count("- [x]") + body.count("- [X]")))
            continue
        # 文首插入说明块（在首个 # 标题之后）
        if body.startswith("#"):
            nl = body.find("\n")
            body = body[: nl + 1] + "\n" + HEADER.format(basis=BASIS.get(fn, "见任务表第 0 节已完成基线。")) + body[nl + 1 :]
        else:
            body = HEADER.format(basis=BASIS.get(fn, "")) + body
        open(dst, "w", encoding="utf-8", newline="\n").write(body + "\n")
        # 统计校验
        after = body
        report.append((fn, checked, kept,
                       after.count("- [ ]"), after.count("- [x]") + after.count("- [X]")))
    print(f"{'文档':<58} {'本轮勾':>6} {'保留':>5} {'终未勾':>6} {'终已勾':>6}")
    for fn, c, k, u, x in report:
        print(f"{fn:<58} {c:>6} {k:>5} {u:>6} {x:>6}")

if __name__ == "__main__":
    main()
