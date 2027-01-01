#!/usr/bin/env python3
"""按章节号读取 docs/ 下的文档，只输出需要的那几节，避免整份通读。

用法：
  python3 scripts/doc-section.py 06              列出 06 的章节目录（带行号，很短）
  python3 scripts/doc-section.py -s 退出码       在全部文档里搜关键词，列出命中的章节和片段
  python3 scripts/doc-section.py 06 -s 租户 RLS  只搜 06；多个词要在同一节（很长的节按条目）里都出现，不分大小写
  python3 scripts/doc-section.py 06 3.6          输出 06 的 §3.6（到下一个同级或更高级标题为止）
  python3 scripts/doc-section.py 06 3.6 2.12     一次输出多节
  python3 scripts/doc-section.py 05 3a           05 的「3a 回答 Bot」
  python3 scripts/doc-section.py 07 9            07 的任务台账

章节号匹配标题的第一个词（去掉末尾的「.」「、」）；匹配不到时退回为标题包含该文字。
有任何一节找不到，退出码为 1；同一次要的其他章节照常输出。
"""
import pathlib
import re
import sys

DOCS = pathlib.Path(__file__).resolve().parent.parent / "docs"
HEAD = re.compile(r"^(#{1,6})\s+(.*)$")
SEARCH_FLAGS = ("-s", "--search")
MAX_SECTIONS = 20  # 搜索最多列几节
MAX_SNIPPETS = 2  # 每节最多给几个片段
LONG_SECTION = 200  # 超过这么多行的节，按顶格的「- 」条目拆开搜（02 的决策记录有两千多行在一节里）
SNIPPET_PAD = 40  # 片段在关键词前后各留几个字


def find_doc(num: str) -> pathlib.Path:
    hits = sorted(DOCS.glob(f"{num}-*.md"))
    if not hits:
        sys.exit(f"找不到 docs/{num}-*.md")
    return hits[0]


def headings(lines):
    """返回 [(行号, 级别, 标题文字)]，跳过代码块里的 #。"""
    out, fence = [], False
    for i, line in enumerate(lines):
        if line.startswith("```"):
            fence = not fence
            continue
        if fence:
            continue
        m = HEAD.match(line)
        if m:
            out.append((i, len(m.group(1)), m.group(2).strip()))
    return out


def section_id(title: str) -> str:
    first = title.split()[0] if title.split() else ""
    return first.rstrip(".、")


def pick(heads, key):
    key = key.lstrip("§").rstrip(".、")
    exact = [h for h in heads if section_id(h[2]) == key]
    if exact:
        return exact[0]
    loose = [h for h in heads if key in h[2]]
    return loose[0] if loose else None


def snippet(line, m):
    start, end = max(0, m.start() - SNIPPET_PAD), min(len(line), m.end() + SNIPPET_PAD)
    return ("…" if start else "") + line[start:end].strip() + ("…" if end < len(line) else "")


def search_units(lines):
    """返回 [(起始行, 结束行, 标题)]：一节一段，太长的节按顶格条目拆开。"""
    heads = headings(lines)
    if not heads or heads[0][0] > 0:
        heads.insert(0, (0, 1, "（开头）"))
    out = []
    for n, (start, _lvl, title) in enumerate(heads):
        end = heads[n + 1][0] if n + 1 < len(heads) else len(lines)
        items = []
        if end - start > LONG_SECTION:
            items = [i for i in range(start + 1, end) if lines[i].startswith("- ")]
        out.append((start, items[0] if items else end, title))
        for i, stop in zip(items, items[1:] + [end]):
            bold = re.match(r"- \*\*(.+?)\*\*", lines[i])
            name = bold.group(1) if bold else lines[i][2:]
            out.append((i, stop, f"{title} › {name[:60]}{'…' if len(name) > 60 else ''}"))
    return out


def search(paths, words):
    """按章节搜：每个词都在这一节自己的正文（不含下级小节）或标题里出现才算命中。"""
    pats = [re.compile(re.escape(w), re.I) for w in words]
    any_word = re.compile("|".join(re.escape(w) for w in words), re.I)
    hits = []
    for path in paths:
        lines = path.read_text(encoding="utf-8").splitlines()
        for start, end, title in search_units(lines):
            text = "\n".join(lines[start:end])
            if not all(p.search(text) for p in pats):
                continue
            in_title = all(p.search(title) for p in pats)
            found = []
            for p in pats:  # 每个词先各给一处，再用其余命中补满
                found += [(i, m) for i in range(start, end) if not HEAD.match(lines[i]) and (m := p.search(lines[i]))][:1]
            found += [(i, m) for i in range(start, end) if not HEAD.match(lines[i]) and (m := any_word.search(lines[i]))]
            shown = {}
            for i, m in found:
                if len(shown) < max(MAX_SNIPPETS, len(pats)):
                    shown.setdefault(i, snippet(lines[i], m))
            count = len(any_word.findall(text))
            hits.append((not in_title, -count, path.name, start + 1, end, title, sorted(shown.items())))
    if not hits:
        sys.exit(f"没有哪一节同时包含：{' '.join(words)}")
    hits.sort(key=lambda h: h[:4])
    print(f"命中 {len(hits)} 处章节或条目（标题命中的在前，再按出现次数）")
    for _, neg, name, start, end, title, shown in hits[:MAX_SECTIONS]:
        print(f"\n{name.split('-')[0]}  {title}（第 {start}–{end} 行，{-neg} 处）")
        for i, text in shown:
            print(f"  {i + 1}: {text}")
    if len(hits) > MAX_SECTIONS:
        print(f"\n还有 {len(hits) - MAX_SECTIONS} 处没列出，加一个词或指定文档号缩小范围")


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    flag = next((i for i, a in enumerate(sys.argv[1:3], 1) if a in SEARCH_FLAGS), None)
    if flag:
        words = [w for w in sys.argv[flag + 1:] if w.strip()]
        if not words:
            sys.exit("-s 后面要写关键词")
        search([find_doc(sys.argv[1])] if flag == 2 else sorted(DOCS.glob("*.md")), words)
        return
    path = find_doc(sys.argv[1])
    lines = path.read_text(encoding="utf-8").splitlines()
    heads = headings(lines)
    if len(sys.argv) == 2:
        print(f"# {path.name}（{len(lines)} 行）")
        for i, lvl, title in heads:
            if lvl >= 2:
                print(f"{i + 1:>5}  {'  ' * (lvl - 2)}{title}")
        return
    missing = False
    for key in sys.argv[2:]:
        h = pick(heads, key)
        if not h:
            print(f"!! {path.name} 里没有章节「{key}」，先不带章节号运行看目录")
            missing = True
            continue
        start, lvl, _ = h
        end = len(lines)
        for i, l2, _t in heads:
            if i > start and l2 <= lvl:
                end = i
                break
        print(f"--- {path.name} 第 {start + 1}–{end} 行 ---")
        print("\n".join(lines[start:end]).rstrip())
        print()
    if missing:
        sys.exit(1)


if __name__ == "__main__":
    main()
