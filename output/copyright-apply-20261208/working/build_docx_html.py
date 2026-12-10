import sys
import re
import html
from pathlib import Path

src = Path(sys.argv[1])
out = Path(sys.argv[2])
title = sys.argv[3]
subtitle = sys.argv[4] if len(sys.argv) > 4 else ""

lines = src.read_text(encoding="utf-8").splitlines()
chapters = []
body = []
i = 0
sec_no = 0
list_type = None


def inline(text):
    text = html.escape(text)
    text = re.sub(r"`([^`]+)`", r"<code>\1</code>", text)
    text = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", text)
    return text


def close_list():
    global list_type
    if list_type:
        body.append(f"</{list_type}>")
        list_type = None


def split_row(line):
    return [c.strip() for c in line.strip().strip("|").split("|")]


while i < len(lines):
    line = lines[i].rstrip()
    stripped = line.strip()
    if not stripped:
        close_list()
        i += 1
        continue
    if stripped.startswith("# "):
        close_list()
        i += 1
        continue
    if stripped.startswith("## "):
        close_list()
        sec_no += 1
        text = stripped[3:].strip()
        chapters.append((f"section-{sec_no}", text))
        body.append(f'<h1 id="section-{sec_no}">{inline(text)}</h1>')
        i += 1
        continue
    if stripped.startswith("### "):
        close_list()
        text = stripped[4:].strip()
        body.append(f'<h2>{inline(text)}</h2>')
        i += 1
        continue
    if stripped.startswith("|") and i + 1 < len(lines) and re.match(r"^\s*\|?\s*:?-+:?\s*\|", lines[i + 1]):
        close_list()
        header = split_row(stripped)
        i += 2
        rows = []
        while i < len(lines) and lines[i].strip().startswith("|"):
            rows.append(split_row(lines[i]))
            i += 1
        thead = "".join(f"<th>{inline(c)}</th>" for c in header)
        tbody = "".join("<tr>" + "".join(f"<td>{inline(c)}</td>" for c in r) + "</tr>" for r in rows)
        body.append(f'<table class="data-table"><thead><tr>{thead}</tr></thead><tbody>{tbody}</tbody></table>')
        continue
    if re.match(r"^-\s+", stripped):
        if list_type != "ul":
            close_list()
            body.append("<ul>")
            list_type = "ul"
        body.append(f"<li>{inline(re.sub(r'^-\s+', '', stripped))}</li>")
        i += 1
        continue
    if re.match(r"^\d+\.\s+", stripped):
        if list_type != "ol":
            close_list()
            body.append("<ol>")
            list_type = "ol"
        body.append(f"<li>{inline(re.sub(r'^\d+\.\s+', '', stripped))}</li>")
        i += 1
        continue
    if stripped.startswith(">"):
        close_list()
        body.append(f'<p class="note">&nbsp;&nbsp;{inline(stripped.lstrip("> "))}</p>')
        i += 1
        continue
    body.append(f"<p>{inline(stripped)}</p>")
    i += 1
close_list()

toc = "".join(f'<li><a href="#{anchor}">{inline(text)}</a></li>' for anchor, text in chapters)

css = """
:root {
  --ff-body: "SimSun", "宋体", serif;
  --ff-heading: "SimHei", "黑体", sans-serif;
  --fs-body: 12pt;
  --fs-h1: 16pt;
  --fs-h2: 14pt;
  --fs-cover-title: 26pt;
  --fs-cover-sub: 14pt;
  --fs-toc: 12pt;
  --lh-body: 1.55;
  --fw-bold: 700;
  --fw-normal: 400;
  --color-text: #212121;
  --color-primary: #1565C0;
  --color-muted: #616161;
  --color-border: #D7DEE8;
  --color-head-bg: #EAF2FB;
  --color-note-bg: #F5F7FA;
  --spacing-paragraph: 0.75em;
  --spacing-section: 1.6em;
  --spacing-small: 0.4em;
  --page-content-width: 15.6cm;
  --margin-page: 2.4cm;
  --indent-body: 2em;
  --indent-none: 0;
  --align-center: center;
  --align-left: left;
  --align-justify: justify;
  --border-thin: 1px;
  --border-collapse: collapse;
  --padding-cell: 6px;
  --padding-note: 8px;
}
@page { margin: var(--margin-page); @bottom-center { content: counter(page); } }
@page cover { @bottom-center { content: none; } }
section[role="cover"] { page: cover; }
body {
  max-width: var(--page-content-width);
  margin-left: auto;
  margin-right: auto;
  font-family: var(--ff-body);
  font-size: var(--fs-body);
  line-height: var(--lh-body);
  color: var(--color-text);
}
.cover-title {
  font-family: var(--ff-heading);
  font-size: var(--fs-cover-title);
  font-weight: var(--fw-bold);
  text-align: var(--align-center);
  color: var(--color-primary);
  margin-top: var(--spacing-section);
}
.cover-sub {
  font-family: var(--ff-body);
  font-size: var(--fs-cover-sub);
  text-align: var(--align-center);
  color: var(--color-muted);
  margin-top: var(--spacing-section);
}
.toc-title {
  font-family: var(--ff-heading);
  font-size: var(--fs-h1);
  font-weight: var(--fw-bold);
  text-align: var(--align-center);
  color: var(--color-primary);
}
.toc-list, .toc-list ol, .toc-list ul { list-style: none; }
.toc-list li { font-family: var(--ff-body); font-size: var(--fs-toc); text-align: var(--align-left); text-indent: var(--indent-none); margin-top: var(--spacing-small); }
h1 {
  font-family: var(--ff-heading);
  font-size: var(--fs-h1);
  font-weight: var(--fw-bold);
  color: var(--color-primary);
  background-color: var(--color-head-bg);
  text-align: var(--align-left);
  text-indent: var(--indent-none);
  margin-top: var(--spacing-section);
}
h2 {
  font-family: var(--ff-heading);
  font-size: var(--fs-h2);
  font-weight: var(--fw-bold);
  color: var(--color-primary);
  text-align: var(--align-left);
  text-indent: var(--indent-none);
  margin-top: var(--spacing-section);
}
p {
  font-family: var(--ff-body);
  font-size: var(--fs-body);
  line-height: var(--lh-body);
  text-align: var(--align-justify);
  text-indent: var(--indent-body);
  margin-top: var(--spacing-paragraph);
}
li {
  font-family: var(--ff-body);
  font-size: var(--fs-body);
  line-height: var(--lh-body);
  text-align: var(--align-justify);
  text-indent: var(--indent-none);
  margin-top: var(--spacing-small);
}
code { font-family: var(--ff-body); font-size: var(--fs-body); }
.note {
  border-left: var(--border-thin) solid var(--color-primary);
  background-color: var(--color-note-bg);
  padding: var(--padding-note);
}
.data-table {
  border-collapse: var(--border-collapse);
  width: var(--page-content-width);
  margin-top: var(--spacing-paragraph);
}
.data-table th, .data-table td {
  border: var(--border-thin) solid var(--color-border);
  padding: var(--padding-cell);
  font-family: var(--ff-body);
  font-size: var(--fs-body);
  text-align: var(--align-left);
  text-indent: var(--indent-none);
}
.data-table th { background-color: var(--color-head-bg); font-weight: var(--fw-bold); color: var(--color-primary); }
"""

doc = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="docx-page-size" content="A4">
<title>{html.escape(title)}</title>
<style>{css}</style>
</head>
<body>
<section role="cover">
  <p class="cover-title">{html.escape(title)}</p>
  <p class="cover-sub">{html.escape(subtitle)}</p>
</section>
<section role="cover">
  <nav class="doc-toc" aria-label="文档目录">
    <p class="toc-title">目录</p>
    <ol class="toc-list">{toc}</ol>
  </nav>
</section>
<section role="body" data-page-restart="1">
{''.join(body)}
<p>&nbsp;</p>
</section>
</body>
</html>
"""
out.write_text(doc, encoding="utf-8")
print(f"wrote {out} ({len(chapters)} chapters)")
