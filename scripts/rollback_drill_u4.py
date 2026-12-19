#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""MiniBrowser U4 便携包文件级回滚演练。

只操作工作区临时目录中的 resources/app、version、README.txt 子集：
  1) 模拟安装 0.1.216 -> 回读版本/哈希/主题数/marker/新增模块
  2) 回滚到 0.1.212（原始 zip）-> 回读并逐文件比对
  3) 重装 0.1.216 -> 回读并逐文件比对

边界：不是 NSIS 安装器执行，不写注册表/开始菜单，不依赖真实桌面会话。
用法：
  python rollback_drill_u4.py --old <0.1.212.zip> --new <0.1.216.zip> \
      --dir .tmp-u4-drill --report u4-rollback-drill-20261217.json
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
import zipfile
import zlib

APP = "resources/app/"
KEY_FILES = [
    "app.js",
    "app.css",
    "index.html",
    "liquid-start.js",
    "app/skin-loader.cjs",
    "app/skins/registry.cjs",
]
R3_FILES = [
    "app.js",
    "app.css",
    "index.html",
    "liquid-start.js",
    "app/skin-loader.cjs",
    "app/skins/registry.cjs",
    "app/skins/aurora-page.cjs",
    "app/skins/skin6.cjs",
    "app/skins/skin8.cjs",
    "app/skins/ui10.cjs",
    "themes/aurora-page.css",
    "themes/palette.css",
    "themes/skin6.css",
    "themes/skin8.css",
    "themes/ui10.css",
]
NEW_MODULES = [
    "electron/work/delegation.mjs",
    "electron/work/check-work-mode.mjs",
    "electron/work/canary.mjs",
    "electron/work/process/dependency-mirror.mjs",
    "electron/perf/startup-budget.mjs",
]


def zip_index(path):
    z = zipfile.ZipFile(path)
    bad = z.testzip()
    if bad is not None:
        raise RuntimeError(f"zip 损坏 {path}: {bad}")
    files = [i for i in z.infolist() if not i.is_dir()]
    roots = {i.filename.split("/", 1)[0] for i in files}
    if len(roots) != 1:
        raise RuntimeError(f"zip 根目录不唯一: {roots}")
    prefix = next(iter(roots)) + "/"
    app = {i.filename[len(prefix):]: i for i in files if i.filename.startswith(prefix + APP)}
    root = {}
    for name in ("version", "README.txt"):
        full = prefix + name
        hits = [i for i in files if i.filename == full]
        if not hits:
            raise RuntimeError(f"缺少 {name}: {path}")
        root[name] = hits[0]
    return z, prefix, app, root


def sha_bytes(b):
    return hashlib.sha256(b).hexdigest()


def sha_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def extract_app(z, app, target):
    app_dir = os.path.join(target, "app")
    for full, info in app.items():
        rel = full[len(APP):]
        dest = os.path.join(app_dir, *rel.split("/"))
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        with z.open(info) as src, open(dest, "wb") as out:
            shutil.copyfileobj(src, out)


def write_root(z, root, target):
    for name, info in root.items():
        with open(os.path.join(target, name), "wb") as out:
            out.write(z.read(info))


def sync_app(z, app, target, label):
    """把 target 的 app 树同步为 zip 中的 app 树（覆盖变动 + 删除多余）。"""
    app_dir = os.path.join(target, "app")
    written = 0
    for full, info in app.items():
        rel = full[len(APP):]
        dest = os.path.join(app_dir, *rel.split("/"))
        if os.path.exists(dest) and os.path.getsize(dest) == info.file_size and \
                zlib.crc32(open(dest, "rb").read()) & 0xFFFFFFFF == info.CRC:
            continue
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        with z.open(info) as src, open(dest, "wb") as out:
            shutil.copyfileobj(src, out)
        written += 1
    want = {full[len(APP):] for full in app}
    removed = 0
    for dirpath, _dirs, files in os.walk(app_dir):
        for fn in files:
            p = os.path.join(dirpath, fn)
            rel = os.path.relpath(p, app_dir).replace(os.sep, "/")
            if rel not in want:
                os.remove(p)
                removed += 1
    return {"written": written, "removed": removed, "label": label}


def zip_identity(z, app, root):
    pkg = json.loads(z.read(app[APP + "package.json"]).decode("utf-8"))
    meta = json.loads(z.read(app[APP + "electron/version-meta.json"]).decode("utf-8"))
    root_ver = z.read(root["version"]).decode("utf-8", "replace").strip()
    return {"version": pkg["version"], "buildSeq": int(meta["buildSeq"]), "rootVersion": root_ver}


def tree_diff(z, app, target):
    """逐文件比较 target/app 与 zip 的 app 树；返回差异列表。"""
    app_dir = os.path.join(target, "app")
    diffs = []
    want = {full[len(APP):]: info for full, info in app.items()}
    for rel, info in want.items():
        p = os.path.join(app_dir, *rel.split("/"))
        if not os.path.exists(p):
            diffs.append({"file": rel, "why": "missing"})
            continue
        data = open(p, "rb").read()
        if len(data) != info.file_size or (zlib.crc32(data) & 0xFFFFFFFF) != info.CRC:
            diffs.append({"file": rel, "why": "content"})
    for dirpath, _dirs, files in os.walk(app_dir):
        for fn in files:
            p = os.path.join(dirpath, fn)
            rel = os.path.relpath(p, app_dir).replace(os.sep, "/")
            if rel not in want:
                diffs.append({"file": rel, "why": "extra"})
    return diffs


def theme_count(app_dir):
    reg = os.path.join(app_dir, "app", "skins", "registry.cjs")
    code = (
        "const r=require(process.argv[1]);"
        "const n=Object.values(r.GROUPS).reduce((a,g)=>a+g.keys.length,0);"
        "process.stdout.write(String(n));"
    )
    out = subprocess.run(["node", "-e", code, reg], capture_output=True, text=True)
    if out.returncode != 0:
        raise RuntimeError("主题注册表读取失败: " + out.stderr.strip())
    # registry 含 28 个显式键；「原版 default」为省略键的隐式主题（skin-loader 以 default 为基线）。
    return int(out.stdout.strip()) + 1


def readback(target, zip_path, app, z, root):
    app_dir = os.path.join(target, "app")
    pkg = json.load(open(os.path.join(app_dir, "package.json"), encoding="utf-8"))
    meta = json.load(open(os.path.join(app_dir, "electron", "version-meta.json"), encoding="utf-8"))
    ver_file = open(os.path.join(target, "version"), "r", encoding="utf-8", errors="replace").read().strip()
    readme = open(os.path.join(target, "README.txt"), "r", encoding="utf-8", errors="replace").readline().strip()
    app_js = open(os.path.join(app_dir, "app.js"), "r", encoding="utf-8", errors="replace").read()
    hashes = {"features": {}, "r3": {}}
    for rel in KEY_FILES:
        hashes["features"][rel] = sha_file(os.path.join(app_dir, *rel.split("/")))
    for rel in R3_FILES:
        hashes["r3"][rel] = sha_file(os.path.join(app_dir, *rel.split("/")))
    # 与目标 zip 的对应文件哈希逐一对齐（避免读回的是别的版本）
    zip_hashes = {"features": {}, "r3": {}}
    for kind, lst in (("features", KEY_FILES), ("r3", R3_FILES)):
        for rel in lst:
            info = app[APP + rel]
            zip_hashes[kind][rel] = sha_bytes(z.read(info))
    modules = {rel: os.path.exists(os.path.join(app_dir, *rel.split("/"))) for rel in NEW_MODULES}
    state = {
        "packageJsonVersion": pkg.get("version"),
        "versionMeta": {"version": meta.get("version"), "buildSeq": meta.get("buildSeq"), "builtAt": meta.get("builtAt")},
        "rootVersionFile": ver_file,
        "readmeFirstLine": readme,
        "themes": theme_count(app_dir),
        "marker": {
            "MB_WORK_MODE": "MB_WORK_MODE" in app_js,
            "MB_WORK_MODE_VIEW": "MB_WORK_MODE_VIEW" in app_js,
            "data-work-mode": "data-work-mode" in app_js,
        },
        "newModules": modules,
        "hashMatchesZip": hashes == zip_hashes,
        "hashes": hashes,
        "zipPath": os.path.basename(zip_path),
    }
    return state


def check_state(state, expect_version, expect_seq, expect_modules, expect_root_version=None):
    errs = []
    if state["packageJsonVersion"] != expect_version:
        errs.append(f"package.json version={state['packageJsonVersion']} != {expect_version}")
    if state["versionMeta"]["version"] != expect_version or state["versionMeta"]["buildSeq"] != expect_seq:
        errs.append(f"version-meta={state['versionMeta']} != {expect_version}/{expect_seq}")
    want_root = expect_root_version or expect_version
    if state["rootVersionFile"] != want_root:
        errs.append(f"version 文件={state['rootVersionFile']!r} != {want_root!r}")
    if expect_version not in state["readmeFirstLine"]:
        errs.append(f"README 首行未含版本: {state['readmeFirstLine']!r}")
    if state["themes"] != 29:
        errs.append(f"主题数={state['themes']} != 29")
    if not all(state["marker"].values()):
        errs.append(f"marker 缺失: {state['marker']}")
    if not state["hashMatchesZip"]:
        errs.append("关键文件哈希与目标 zip 不一致")
    for rel, want in expect_modules.items():
        if state["newModules"][rel] != want:
            errs.append(f"新增模块 {rel} 存在={state['newModules'][rel]} 期望={want}")
    return errs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--old", required=True)
    ap.add_argument("--new", required=True)
    ap.add_argument("--dir", default=".tmp-u4-drill")
    ap.add_argument("--report", default="u4-rollback-drill-20261217.json")
    args = ap.parse_args()

    t0 = time.time()
    z_old, pre_old, app_old, root_old = zip_index(args.old)
    z_new, pre_new, app_new, root_new = zip_index(args.new)
    new_id = zip_identity(z_new, app_new, root_new)
    old_id = zip_identity(z_old, app_old, root_old)
    added = sorted(set(app_new) - set(app_old))
    removed = sorted(set(app_old) - set(app_new))
    changed = sorted(f for f in set(app_old) & set(app_new)
                     if (app_old[f].CRC, app_old[f].file_size) != (app_new[f].CRC, app_new[f].file_size))

    work = os.path.abspath(args.dir)
    if os.path.exists(work):
        shutil.rmtree(work)
    install = os.path.join(work, "install")
    os.makedirs(install)

    steps = []

    # 1) 安装新版本
    extract_app(z_new, app_new, install)
    write_root(z_new, root_new, install)
    s1 = readback(install, args.new, app_new, z_new, root_new)
    e1 = check_state(s1, new_id["version"], new_id["buildSeq"], {m[len(APP):]: True for m in added})
    d1 = tree_diff(z_new, app_new, install)
    steps.append({"step": f"install-{new_id['version']}", "ok": not e1 and not d1, "errors": e1,
                  "treeDiffCount": len(d1), "state": s1})
    hash_after_install = sha_file(os.path.join(install, "app", "app.js"))

    # 2) 回滚到基线版本
    rb = sync_app(z_old, app_old, install, "rollback")
    write_root(z_old, root_old, install)
    s2 = readback(install, args.old, app_old, z_old, root_old)
    # 基线 0.1.212 的根 version 文件仍是 Electron 运行时版本 45.3.2（0.1.213 起才改为应用版本号）
    e2 = check_state(s2, old_id["version"], old_id["buildSeq"], {m[len(APP):]: False for m in added},
                     expect_root_version=old_id["rootVersion"])
    d2 = tree_diff(z_old, app_old, install)
    steps.append({"step": f"rollback-{old_id['version']}", "ok": not e2 and not d2, "errors": e2,
                  "treeDiffCount": len(d2), "sync": rb, "state": s2})

    # 3) 重装新版本
    ri = sync_app(z_new, app_new, install, "reinstall")
    write_root(z_new, root_new, install)
    s3 = readback(install, args.new, app_new, z_new, root_new)
    e3 = check_state(s3, new_id["version"], new_id["buildSeq"], {m[len(APP):]: True for m in added})
    d3 = tree_diff(z_new, app_new, install)
    hash_after_reinstall = sha_file(os.path.join(install, "app", "app.js"))
    steps.append({"step": f"reinstall-{new_id['version']}", "ok": not e3 and not d3, "errors": e3,
                  "treeDiffCount": len(d3), "sync": ri, "state": s3})

    if not steps[0]["ok"]:
        steps[-1]["ok"] = steps[-1]["ok"] and False
    report = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "oldZip": {"path": args.old, "sha256": sha_file(args.old), "appEntries": len(app_old),
                   "size": os.path.getsize(args.old), **old_id},
        "newZip": {"path": args.new, "sha256": sha_file(args.new), "appEntries": len(app_new),
                   "size": os.path.getsize(args.new), **new_id},
        "diffVsOld": {"added": added, "removed": removed, "changed": changed},
        "roundTripHashEqual": hash_after_install == hash_after_reinstall,
        "allPass": all(s["ok"] for s in steps) and hash_after_install == hash_after_reinstall,
        "durationMs": int((time.time() - t0) * 1000),
        "boundary": "文件级便携包 app 树演练：不解压 Electron 运行时，不执行 NSIS 安装器，不写注册表/开始菜单/桌面，不含 0.1.211 回滚目标。",
        "steps": steps,
    }
    with open(args.report, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    shutil.rmtree(work, ignore_errors=True)
    print(json.dumps({
        "allPass": report["allPass"],
        "roundTripHashEqual": report["roundTripHashEqual"],
        "added": added, "removedLen": len(removed), "changed": changed,
        "steps": [{"step": s["step"], "ok": s["ok"], "errors": s["errors"], "treeDiffCount": s["treeDiffCount"]} for s in steps],
        "report": os.path.abspath(args.report),
    }, ensure_ascii=False, indent=2))
    return 0 if report["allPass"] else 1


if __name__ == "__main__":
    sys.exit(main())
