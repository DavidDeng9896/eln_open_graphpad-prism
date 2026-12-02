#!/usr/bin/env python3
"""列出 .prism 内的 Graph sheet，并按指定 graph 生成 QuickLook 预览。

用法：
  prismgraph.py list   <source.prism>
  prismgraph.py render <source.prism> <graph-id> <out.png>

原理：.prism 是 zip；document.json 的 uiSettings.currentSheets.graph 决定
QuickLook 预览哪张图。复制一份工程、只改这个字段，再交给 prismthumb 渲染。
"""
import json
import os
import subprocess
import sys
import tempfile
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
THUMB = os.path.join(HERE, "prismthumb")
RENDER_PS1 = os.path.join(HERE, "prismrender.ps1")


def read_document(zf):
    return json.loads(zf.read("document.json").decode("utf-8"))


def graph_list(source):
    with zipfile.ZipFile(source) as zf:
        doc = read_document(zf)
        ids = doc.get("sheets", {}).get("graphs", [])
        current = (doc.get("uiSettings", {}).get("currentSheets", {}) or {}).get("graph")
        graphs = []
        for gid in ids:
            title = ""
            try:
                sheet = json.loads(zf.read(f"graphs/{gid}/sheet.json").decode("utf-8"))
                title = sheet.get("title") or ""
            except Exception:
                title = ""
            graphs.append({"id": gid, "title": title or gid[:8]})
        return graphs, current


def render_graph(source, graph_id, output):
    with zipfile.ZipFile(source) as zf:
        names = zf.namelist()
        doc = read_document(zf)
        if graph_id not in doc.get("sheets", {}).get("graphs", []):
            raise SystemExit(f"graph not found: {graph_id}")
        doc.setdefault("uiSettings", {}).setdefault("currentSheets", {})["graph"] = graph_id
        doc["uiSettings"]["currentSheetType"] = "Graph"
        data = json.dumps(doc, ensure_ascii=False).encode("utf-8")

        fd, tmp = tempfile.mkstemp(prefix="prism-graph-", suffix=".prism")
        os.close(fd)
        try:
            with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as out:
                for name in names:
                    payload = data if name == "document.json" else zf.read(name)
                    out.writestr(name, payload)
            if sys.platform == "win32":
                result = subprocess.run(
                    [
                        "powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass",
                        "-File", RENDER_PS1, "-PrismFile", tmp, "-OutFile", output,
                    ],
                    capture_output=True, text=True, timeout=90,
                    encoding="utf-8", errors="replace"
                )
            else:
                result = subprocess.run(
                    [THUMB, tmp, output],
                    capture_output=True, text=True, timeout=30
                )
            if result.returncode != 0:
                sys.stderr.write(result.stderr or "thumbnail failed\n")
                raise SystemExit(result.returncode)
        finally:
            try:
                os.unlink(tmp)
            except OSError:
                pass


def main():
    if len(sys.argv) < 3:
        raise SystemExit("usage: prismgraph.py list <source> | render <source> <graph-id> <out.png>")
    mode, source = sys.argv[1], sys.argv[2]
    if mode == "list":
        graphs, current = graph_list(source)
        print(json.dumps({"graphs": graphs, "current": current}, ensure_ascii=False))
    elif mode == "render":
        if len(sys.argv) < 5:
            raise SystemExit("render needs graph-id and output path")
        render_graph(source, sys.argv[3], sys.argv[4])
    else:
        raise SystemExit("unknown mode: " + mode)


if __name__ == "__main__":
    main()
