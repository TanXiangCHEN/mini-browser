from pathlib import Path
from html import escape

ROOT = Path(r"D:\hhhhhhhhh")
OUT = ROOT / "output" / "copyright-source-20261208"
# 全部核心源码按固定顺序拼接；取前 1500 行和后 1500 行，组成 60 页 × 50 行。
# main.mjs 置首：前 30 页均为常规源码行，避免出现单条超长生成行导致文档换行失控。
back_tail_service = []
corpus = []
for rel in [
    "electron/main.mjs",
    "engine/server.mjs",
    "electron/aichat/docgen/docx.mjs",
    "electron/aichat/docgen/service.mjs",
    "electron/cli/gate.mjs",
    "electron/cli/security.mjs",
    "electron/aichat/turn-files.mjs",
]:
    lines = (ROOT / rel).read_text(encoding="utf-8").splitlines()
    corpus.extend(lines)
    if rel == "electron/aichat/docgen/service.mjs":
        back_tail_service = lines[-28:]

selected = corpus[:1500] + corpus[-1500:]
assert len(selected) == 3000, len(selected)

md_lines = [
    "# Mini Browser 源程序鉴别材料",
    "",
    "本材料由 0.1.149 版本核心源码按固定顺序拼接后取前 1500 行与后 1500 行组成，共 3000 行、60 页，每页 50 行。",
    "",
    "```text",
]
for i, line in enumerate(selected, 1):
    md_lines.append(f"{i:04d}  {line}")
md_lines.append("```")
(OUT / "stage1" / "organized_draft.md").write_text("\n".join(md_lines) + "\n", encoding="utf-8")

pages = []
for p in range(60):
    chunk = selected[p * 50 : (p + 1) * 50]
    assert len(chunk) == 50
    lines_html = []
    for j, line in enumerate(chunk, 1):
        no = p * 50 + j
        code = escape(line.replace("\t", "    ")) or "&nbsp;"
        lines_html.append(
            f'<p class="code-line"><span class="ln">{no:04d}</span><span class="code">{code}</span></p>'
        )
    restart = ' data-page-restart="1"' if p == 0 else ""
    pages.append(
        '<section role="source-page" class="code-page" data-orientation="landscape"'
        ' data-margin-top="0.8" data-margin-bottom="0.8" data-margin-left="0.8"'
        ' data-margin-right="0.8"' + restart + ">" + "".join(lines_html) + "</section>"
    )
pages[-1] = pages[-1].replace("</section>", '<p class="tail">&nbsp;</p></section>')

html = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="docx-page-size" content="A4">
<title>Mini Browser 源程序鉴别材料</title>
<style>
:root {
  --ff-mono: "Consolas", "Courier New", monospace;
  --ff-body: var(--ff-mono);
  --fs-code: 12pt;
  --fs-body: var(--fs-code);
  --lh-code: 0.86;
  --fw-normal: 400;
  --color-text: #111111;
  --color-line-no: #666666;
  --page-content-width: 26cm;
  --margin-page: 0.8cm;
  --indent-none: 0;
  --spacing-none: 0;
}
@page source {
  size: landscape;
  margin: var(--margin-page);
  @top-center { content: "Mini Browser 本地优先智能浏览器软件 V0.1.149 源程序"; }
  @bottom-center { content: "第 " counter(page) " 页 / 共 " counter(pages) " 页"; }
}
section[role="source-page"] { page: source; }
body {
  max-width: var(--page-content-width);
  margin-left: auto;
  margin-right: auto;
  font-family: var(--ff-mono);
  font-size: var(--fs-code);
  line-height: var(--lh-code);
  color: var(--color-text);
}
.code-page { margin: var(--spacing-none); padding: var(--spacing-none); }
.code-line {
  margin: var(--spacing-none);
  padding: var(--spacing-none);
  text-indent: var(--indent-none);
  font-family: var(--ff-mono);
  font-size: var(--fs-code);
  line-height: var(--lh-code);
  white-space: pre;
}
.ln { color: var(--color-line-no); }
.code { color: var(--color-text); }
.tail { margin: var(--spacing-none); padding: var(--spacing-none); text-indent: var(--indent-none); font-family: var(--ff-body); font-size: var(--fs-body); line-height: var(--lh-code); }
</style>
</head>
<body>
""" + "".join(pages) + """
</body>
</html>
"""
(OUT / "stage2" / "formatted-源程序鉴别材料.html").write_text(html, encoding="utf-8")
print(f"wrote {len(selected)} lines, {len(pages)} pages")
