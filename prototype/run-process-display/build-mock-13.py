#!/usr/bin/env python3
"""Builds target/ui-samples/ui-standards-mock-13.html from today's real CSS of apps/web/src and a hand-made DOM."""
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]  # the repository root
SRC = REPO / "apps/web/src"
OUT = REPO / "target/ui-samples/ui-standards-mock-13.html"

# The cascade order of writing-workspace.css, then the files that the components import.
REAL = ["ui-base.css", "scroll.css", "workspace.css", "tree.css", "manuscript.css", "assistant.css", "export.css",
        "symbol-button.css", "assistant-answer.css", "assistant-composer.css"]
real_css = "\n".join(f"/* ===== apps/web/src/{name} (unchanged) ===== */\n" + (SRC / name).read_text() for name in REAL)

SAMPLE_CSS = """
/* ===== Page of the sample only (not product) ===== */
html, body { height: auto; }
body { padding: 36px 40px 64px; }
.page-title { margin: 0 0 6px; font: 600 var(--text-20)/1.5 var(--font-serif); color: var(--ink); }
.page-lead { margin: 0 0 30px; color: var(--muted); font-size: var(--text-13); line-height: 1.7; }
.cap { display: flex; align-items: baseline; gap: 14px; margin: 0 0 10px; font-size: var(--text-13); line-height: 22px; color: var(--muted); }
.cap b { flex: none; color: var(--ink); font: 600 var(--text-14)/22px var(--font-serif); }
.cap em { flex: none; padding: 0 8px; border-radius: var(--radius-12); background: var(--fill); color: var(--muted); font-style: normal; font-size: var(--text-12); }
.frame { position: relative; width: 1360px; margin: 0 0 44px; border: 1px solid var(--line-strong); border-radius: var(--radius-12); overflow: hidden; }
.frame .editor-panel, .frame .tree-panel nav > ul { overflow: hidden; }
/* The product places the lines of the paragraphs by the window height (38vh). The sample has no window. */
.frame .paragraph-rail-place { top: 240px; transform: none; }
.new-list { width: 1360px; margin: 8px 0 0; padding: 22px 28px 20px; border: 1px solid var(--line-strong); border-radius: var(--radius-12); background: var(--surface); box-sizing: border-box; }
.new-list h2 { margin: 0 0 4px; font: 600 var(--text-17)/1.6 var(--font-serif); color: var(--ink); }
.new-list > p { margin: 0 0 10px; color: var(--muted); font-size: var(--text-12); }
.new-list ol { margin: 0; padding: 0; list-style: none; counter-reset: n; }
.new-list li { display: grid; grid-template-columns: 28px 160px minmax(0, 1fr); padding: 7px 0; border-top: 1px solid var(--line); color: var(--ink-soft); font-size: var(--text-13); line-height: 20px; counter-increment: n; }
.new-list li::before { content: counter(n); color: var(--faint); font-variant-numeric: tabular-nums; }
.new-list li b { font-weight: 600; color: var(--ink); }
.new-list li span { color: var(--ink-soft); }

/* ===== NEW parts of this sample (each one is in the list at the end of the page) ===== */
/* 1. A sentence of the assistant between the steps: the text of an answer, one step quieter. */
.work-say { margin: 0 0 4px; color: var(--muted); }
/* 2. The symbol of a step: a box of 14 px in the faint colour, before the text. */
.assistant-steps li, .work-live { display: flex; align-items: center; gap: 6px; }
.work-symbol { flex: none; display: grid; place-items: center; width: 14px; height: 14px; color: var(--faint); }
.assistant-steps .work-symbol svg { transform: none; transition: none; }
.work-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 3. The one line of the step in work, with a soft shimmer. It has the values of the line 做了 N 步. */
.work-live { margin: 0 -8px 8px; padding: 4px 8px; color: var(--muted); font-size: var(--text-12); line-height: 18px; }
.work-live .work-text { background: linear-gradient(90deg, var(--muted) 0%, var(--muted) 38%, var(--faint) 50%, var(--muted) 62%, var(--muted) 100%) 0 0 / 260% 100%; -webkit-background-clip: text; background-clip: text; color: transparent; animation: work-shimmer 1.8s linear infinite; animation-delay: -1.05s; }
@keyframes work-shimmer { from { background-position: 100% 0; } to { background-position: 0 0; } }
@media (prefers-reduced-motion: reduce) { .work-live .work-text { animation: none; background: none; color: inherit; } }
/* 4. A step that opens (a web search): the fold arrow after its text, and its sources as small chips below it. */
.assistant-steps li.work-step-opens { display: block; padding: 0; }
.assistant-exchange .assistant-steps li button { display: flex; align-items: center; gap: 6px; max-width: 100%; padding: 3px 0; text-align: left; }
.work-sources { display: flex; flex-wrap: wrap; gap: 6px; margin: 3px 0 7px; padding: 0 0 0 20px !important; list-style: none; }
.assistant-steps .work-sources li { box-sizing: border-box; gap: 0; max-width: 100%; height: 24px; padding: 0 7px; border: 1px solid var(--line); border-radius: var(--radius-6); background: var(--fill); color: var(--ink-soft); white-space: nowrap; }
.work-sources li span { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--muted); }
.work-sources li span::before { content: " · "; white-space: pre; color: var(--faint); }
/* 5. A subtask as a line of the list: the 9 px mark of today, its title, and its state at the right. */
.work-subtask { width: 100%; }
.work-subtask .assistant-subrun-mark { box-sizing: border-box; border-color: var(--faint); }
.work-subtask[data-subrun-state="completed"] .assistant-subrun-mark { background: var(--faint); }
.work-subtask[data-subrun-state="working"] .assistant-subrun-mark { border-radius: var(--radius-mark); transform: rotate(45deg); }
.work-state { flex: none; margin-left: auto; padding-left: 12px; color: var(--faint); }
/* 6. A message of the author in the middle of the work: the bubble of the standard, at its place in time. */
.assistant-author.work-author { margin: 12px 0 18px; }
/* 7. An answer: a table, a term as code, and a link. */
.assistant-answer table { width: 100%; border-collapse: collapse; white-space: normal; line-height: 20px; }
.assistant-answer th { padding: 0 12px 5px 0; border-bottom: 1px solid var(--line-strong); color: var(--muted); font-size: var(--text-12); font-weight: 400; text-align: left; white-space: nowrap; }
.assistant-answer td { padding: 6px 12px 6px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
.assistant-answer :is(th, td):last-child { padding-right: 0; }
.assistant-answer tr:last-child td { border-bottom: 0; }
.assistant-answer code { padding: 2px 5px; border-radius: var(--radius-4); background: var(--fill); font-family: var(--font-ui); font-size: var(--text-12); }
.assistant-answer a { color: inherit; text-decoration: underline; text-decoration-color: var(--muted); text-underline-offset: 3px; }
/* 8. The button back to the newest text: a round symbol button above the composer. */
.to-bottom { position: absolute; top: -36px; left: 50%; display: grid; place-items: center; width: 28px; height: 28px; margin: 0 0 0 -14px; padding: 0; border: 0; border-radius: var(--radius-round); background: var(--surface); box-shadow: var(--shadow-menu); color: var(--muted); cursor: pointer; }
"""

L = 'fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"'


def svg(body: str, size: int, box: str = "0 0 16 16", extra: str = "") -> str:
    return f'<svg viewBox="{box}" width="{size}" height="{size}" aria-hidden="true" focusable="false"{extra}>{body}</svg>'


def path(d: str) -> str:
    return f'<path d="{d}" {L}/>'


# The symbols of ui-symbols.tsx.
DOWN = svg(path("M4 6l4 4 4-4"), 10)
SEARCH15 = svg(f'<circle cx="8" cy="8" r="5.5" {L}/>' + path("m12 12 5 5"), 15, "0 0 20 20")
PLUS = svg(path("M8 3v10M3 8h10"), 14)
FOLD = svg(path("M6 4l4 4-4 4"), 11)
MORE = svg('<circle cx="3.5" cy="8" r="1.1"/><circle cx="8" cy="8" r="1.1"/><circle cx="12.5" cy="8" r="1.1"/>', 16,
           extra=' fill="currentColor"')
SETTINGS = svg(f'<circle cx="10" cy="10" r="2.6" {L}/>'
               + path("M10 2.5v2.2M10 15.3v2.2M2.5 10h2.2M15.3 10h2.2M4.7 4.7l1.6 1.6M13.7 13.7l1.6 1.6M4.7 15.3l1.6-1.6M13.7 6.3l1.6-1.6")
               + f'<circle cx="10" cy="10" r="5.4" {L}/>', 18, "0 0 20 20")
DOWNLOAD = svg(path("M8 2.5v7.6M5 7.3l3 3 3-3M3 13h10"), 15)
CLOCK = svg(f'<circle cx="8" cy="8" r="5.7" {L}/>' + path("M8 4.8V8l2.2 1.5"), 16)
PANEL = svg(f'<rect x="2" y="3" width="12" height="10" rx="2" {L}/>' + path("M10 3v10"), 16)
COPY = svg(f'<rect x="5.5" y="5.5" width="8" height="8" rx="1.8" {L}/>'
           + path("M10.5 5.5V4.3a1.8 1.8 0 0 0-1.8-1.8H4.3a1.8 1.8 0 0 0-1.8 1.8v4.4a1.8 1.8 0 0 0 1.8 1.8h1.2"), 16)
AGAIN = svg(path("M13 8a5 5 0 1 1-1.5-3.6L13 5.9") + path("M13 2.8v3.1H9.9"), 16)
FORK = svg(path("M8 13.5V9.3M8 9.3L3.6 4.9M8 9.3l4.4-4.4M3.5 7.8V4.8h3M12.5 7.8V4.8h-3"), 16)
MEMORY14 = svg(path("M4.5 2.5h7v11L8 10.8l-3.5 2.7z"), 14)
TO_BOTTOM = svg(path("M8 3.5v9M4.5 9L8 12.5 11.5 9"), 15)

# The symbols of the steps, 14 px. The first four are symbols of the product; the last two are new drawings.
S_CHAPTER = svg(path("M4 2.5h5l3 3v8H4zM9 2.5v3h3"), 14)
S_SEARCH = svg(f'<circle cx="8" cy="8" r="5.5" {L}/>' + path("m12 12 5 5"), 14, "0 0 20 20")
S_MEMORY = MEMORY14
S_SKILL = svg('<path d="M8 1.5l1.5 5 5 1.5-5 1.5-1.5 5-1.5-5-5-1.5 5-1.5z" fill="currentColor"/>', 12)
S_WEB = svg(f'<circle cx="8" cy="8" r="5.7" {L}/>'
            + path("M2.3 8h11.4M8 2.3c-1.7 1.5-2.5 3.4-2.5 5.7s.8 4.2 2.5 5.7c1.7-1.5 2.5-3.4 2.5-5.7S9.7 3.8 8 2.3z"), 14)
S_PAGE = svg(f'<rect x="2.5" y="3.5" width="11" height="9" rx="1.8" {L}/>' + path("M2.5 6.5h11"), 14)


def sym(symbol: str) -> str:
    return f'<span class="work-symbol">{symbol}</span>'


def sb(symbol: str, name: str, extra: str = "") -> str:
    return f'<button type="button" class="symbol-button" aria-label="{name}"{extra}>{symbol}</button>'


VOLUMES = [("卷一　雨季", ["第一章　客船", "第二章　夜雨", "第三章　渡口", "第四章　对岸"]),
           ("卷二　旧账", ["第五章　船资", "第六章　灯", "第七章　无名的人"])]


def tree() -> str:
    rows = ""
    for title, chapters in VOLUMES:
        items = "".join(
            f'<li data-chapter-id="c"><button type="button" data-chapter-id="c" data-chapter-title'
            f'{" aria-current=\"true\"" if name == "第三章　渡口" else ""}>{name}</button>'
            f'{sb(MORE, "章菜单", " data-chapter-menu")}</li>' for name in chapters)
        rows += (f'<li data-volume-expanded="true"><div class="volume-row"><button type="button" data-volume-expand '
                 f'aria-expanded="true">{FOLD}</button><div class="volume-row-actions"><span data-volume-title>{title}</span>'
                 f'{sb(MORE, "卷菜单", " data-create-chapter-menu")}</div></div><ul>{items}</ul></li>')
    return (f'<aside class="tree-panel"><div class="tree-top"><div class="tree-top-parts"><div class="project-heading"><h1>'
            f'<button type="button" data-project-menu aria-haspopup="menu"><span>夜渡</span>{DOWN}</button></h1></div>'
            f'{sb(SEARCH15, "搜索稿件")}<span class="tree-top-plus">{sb(PLUS, "新建")}</span></div></div>'
            f'<nav aria-label="稿件目录"><ul class="tree-list">{rows}</ul></nav>'
            f'<div class="tree-footer"><a class="symbol-button" aria-label="项目设置">{SETTINGS}</a>'
            f'<button type="button" class="export-entry">{DOWNLOAD}导出稿件</button></div></aside>')


MANUSCRIPT = [
    "雨是傍晚落下来的，到了入夜，江面上已经分不清哪里是水，哪里是天。",
    "沈砚在渡口的草棚下站了半个时辰。棚檐漏雨，他把包袱换到另一只肩上，袖口还是湿了一截。",
    "摆渡的老人蹲在船尾，拿一只破瓢往外舀水，舀一下，停一下，像是在数什么。",
    "“过江？”老人没有抬头。",
    "“过江。”",
    "“五文，先付。”",
    "沈砚摸出铜钱，一枚一枚数在船板上。数到第三枚的时候，对岸亮了一盏灯，又很快灭了。",
    "老人朝那边看了一眼，把瓢扣在船底。“渡头今晚不太平，”他说，“客官要是不急，等天亮再走。”",
    "沈砚没有答话，抬脚上了船。船身往下一沉，缆绳在木桩上磨出一声长响。",
    "#江心",
    "船到江心，雨忽然小了。老人把竹篙横过来，任船顺着水走。",
    "“客官是头一回走这条水路？”",
    "沈砚看着对岸。那盏灯没有再亮，可他知道有人站在那里，和他一样，一动不动地等着。",
    "“不是头一回。”他说，“上一回，是别人替我付的船钱。”",
]


def editor() -> str:
    blocks = "".join(f"<h1>{text[1:]}</h1>" if text.startswith("#") else f"<p>{text}</p>" for text in MANUSCRIPT)
    rail = "".join("<span data-heading></span>" if text.startswith("#")
                   else f'<span{" data-current" if at == 1 else ""}></span>' for at, text in enumerate(MANUSCRIPT))
    return (f'<section class="editor-panel"><div class="paragraph-rail"><div class="paragraph-rail-place">'
            f'<div class="paragraph-rail-lines" aria-hidden="true">{rail}</div></div></div>'
            f'<div class="manuscript-notice"></div><h2>第三章　渡口</h2>'
            f'<div class="manuscript-editor-frame"><div class="manuscript-editor">{blocks}</div></div>'
            f'<div class="editor-status"><section data-manuscript-statistics><span>本章 1286 字</span></section></div></section>')


def composer(working: bool, before: str = "") -> str:
    action = ('<button type="button" class="symbol-button stop-button" aria-label="停止"><span class="stop-square" '
              'aria-hidden="true"></span></button>') if working else ""
    return (f'<div class="composer-dock">{before}<form class="composer"><textarea name="assistant-message" rows="2" '
            f'aria-label="给写作助手的消息" placeholder="给写作助手发消息…"></textarea><div class="composer-controls">'
            f'<button type="button" class="choice-button" aria-haspopup="menu" aria-expanded="false">豆包 Seed 2.1 Pro '
            f'<span class="choice-effort">中</span></button><div class="composer-actions" data-open="{str(working).lower()}">'
            f'{action}</div></div></form></div>')


def author(text: str, cls: str = "") -> str:
    return f'<div class="assistant-author{cls}"><p class="assistant-author-message">{text}</p></div>'


QUESTION = "帮我核对第 3 章：渡口的名字和船资，跟前面写的对得上吗？"
STEER = "船资以第 2 章为准。"
SAY_1 = "我先读第 3 章，再核对渡口和船资两处设定。"
SAY_2 = "设定里没有写渡口的名字，我上网查一下同类地名的写法。"
GROUP = "读了 2 章 · 搜索了 2 次"
LIVE_WEB = "正在网上搜索「江南 古渡口 地名」…"


def say(text: str) -> str:
    return f'<p class="work-say">{text}</p>'


def live(symbol: str, text: str) -> str:
    return f'<p class="work-live">{sym(symbol)}<span class="work-text">{text}</span></p>'


def step(symbol: str, text: str) -> str:
    return f'<li>{sym(symbol)}<span class="work-text">{text}</span></li>'


def group(label: str, opened: bool = False) -> str:
    steps = ""
    if opened:
        sources = "".join(f"<li>{site}<span>{title}</span></li>" for site, title in [
            ("维基百科", "渡口"), ("知乎", "宋代渡船的船资"), ("国学网", "宋代的津渡"),
            ("中华典藏", "梦粱录")])
        steps = ('<ul aria-label="助手的步骤">'
                 + step(S_SKILL, "用了技能「核对前后矛盾」")
                 + step(S_CHAPTER, "读了「第三章　渡口」")
                 + step(S_CHAPTER, "读了「第二章　夜雨」")
                 + step(S_SEARCH, "在全书中搜索了「船资」（5 处）")
                 + step(S_MEMORY, "查看了记忆「夜里摆渡的规矩」")
                 + f'<li class="work-step-opens"><button type="button" aria-expanded="true">{sym(S_WEB)}'
                   f'<span class="work-text">网上搜索了「宋代 渡船 船资 几文」</span>{FOLD}</button>'
                   f'<ul class="work-sources" aria-label="来源">{sources}</ul></li>'
                 + step(S_PAGE, "打开了网页「zh.wikipedia.org」")
                 + '<li class="work-step-opens"><button type="button" class="work-subtask" data-subrun-state="completed">'
                   '<span class="work-symbol"><span class="assistant-subrun-mark"></span></span>'
                   '<span class="work-text">子任务：核对时间线</span><span class="work-state">已完成</span></button></li>'
                 + "</ul>")
    return (f'<div class="assistant-steps"><button type="button" aria-expanded="{str(opened).lower()}">{label}{FOLD}'
            f'</button>{steps}</div>')


def actions() -> str:
    return (f'<div class="answer-actions" data-newest>{sb(COPY, "复制")}{sb(AGAIN, "重新生成")}{sb(FORK, "从这里分出新对话")}'
            f'<time>刚刚</time></div>')


ANSWER_HEAD = (
    '<p><strong>核对结果</strong></p>'
    '<p>第 3 章有<strong>两处</strong>和前文对不上。船资：第 2 章写的是三文，这一章老人开口要五文，按你说的以第 2 章为准。'
    '渡口的名字：第 2 章写过一次 <code>青枫渡</code>，这一章只叫“渡头”，记忆里也没有记。江南的渡口多用“渡”“津”“埠”收尾，'
    '可以看<a href="#">古渡口地名的由来</a>。</p>'
    '<table><thead><tr><th>位置</th><th>现在的写法</th><th>建议</th></tr></thead><tbody>'
    '<tr><td>第 2 章第 4 段</td><td>船资三文</td><td>不改</td></tr>'
    '<tr><td>第 3 章第 6 段</td><td>船资五文</td><td>改成三文</td></tr>'
    '<tr><td>第 3 章第 8 段</td><td>“渡头”</td><td>改成青枫渡</td></tr>'
    '</tbody></table>')
ANSWER_MORE = (
    '<p>另外有两处不算矛盾，但读起来容易让人以为是：</p>'
    '<ol><li>第 2 章说“雨下了三天”，这一章说“雨是傍晚落下来的”。如果是同一场雨，这里要改；如果是停过又下，最好补半句。</li>'
    '<li>老人在第 2 章是“撑篙的”，这一章蹲在船尾舀水，篙放在哪里没有交代，到“江心”那一段才出现。</li></ol>'
    '<p>时间线我另外核对了一遍：沈砚从客船下来到上渡船，前后是同一天的傍晚到入夜，没有问题。对岸的灯在第 4 章才有交代，'
    '这一章先不解释是对的。</p>'
    '<p>如果你同意，我可以把第 6 段和第 8 段的改法直接给出来，你在正文里</p>')


def conversation(frame: int) -> str:
    q = author(QUESTION)
    if frame == 0:
        lines = ["用了技能「核对前后矛盾」", "读了「第三章　渡口」", "读了「第二章　夜雨」", "在全书中搜索了「船资」（5 处）",
                 "查看了记忆「夜里摆渡的规矩」", "网上搜索了「宋代 渡船 船资 几文」", "打开了网页「zh.wikipedia.org」",
                 "正在网上搜索「江南 古渡口 地名」"]
        body = (q + author(STEER)
                + '<ul class="assistant-skill-uses" aria-label="助手的步骤">' + "".join(f"<li>{t}</li>" for t in lines) + "</ul>"
                + "<p data-assistant-run-status>正在处理…</p>"
                + '<div class="assistant-subruns"><button type="button" data-subrun-state="completed">'
                  '<span class="assistant-subrun-mark" aria-hidden="true"></span><span class="assistant-subrun-state">已通读前文</span>'
                  '<span class="assistant-subrun-title">核对时间线</span></button></div>')
        return f'<section class="assistant-exchange">{body}</section><p role="status">要求已收到，将用于当前任务。</p>'
    if frame == 1:
        body = q + say(SAY_1) + live(S_CHAPTER, "正在读第 3 章…")
    elif frame in (2, 3):
        body = (q + say(SAY_1) + group(GROUP, opened=frame == 3) + say(SAY_2) + author(STEER, " work-author")
                + live(S_WEB, LIVE_WEB))
    elif frame in ("4a", "4b"):
        work = (group(GROUP) + author(STEER, " work-author") + group("用时 1 分 12 秒 · 搜索了 1 次") if frame == "4a"
                else author(STEER) + group("用时 1 分 12 秒 · 读了 2 章 · 搜索了 3 次"))
        body = (q + work
                + f'<div class="assistant-result assistant-answer">{ANSWER_HEAD}</div>'
                + f'<div class="memory-line"><button type="button" class="memory-line-sum">{MEMORY14}'
                  f'<span>已记住：其他 · 渡口叫青枫渡，船资三文</span></button></div>'
                + actions())
    else:
        body = (q + say(SAY_1) + group(GROUP) + say(SAY_2) + author(STEER, " work-author") + group("搜索了 1 次")
                + f'<div class="assistant-result assistant-answer" id="streaming">{ANSWER_HEAD}{ANSWER_MORE}</div>')
        pin = f'<div class="assistant-question-pin" aria-hidden="true"><div><p><span>{STEER}</span></p></div></div>'
        return f'{pin}<section class="assistant-exchange">{body}</section>'
    return f'<section class="assistant-exchange">{body}</section>'


def panel(frame: int) -> str:
    before = (f'<button type="button" class="to-bottom" aria-label="回到底部">{TO_BOTTOM}</button>') if frame == 5 else ""
    return (f'<aside class="agent-panel"><div class="assistant-body"><header class="agent-header"><strong>写作助手</strong>'
            f'{sb(PLUS, "新对话")}{sb(CLOCK, "历史对话")}</header>'
            f'<div class="assistant-conversation soft-edge" id="conversation-{frame}">{conversation(frame)}</div>'
            f'{composer(frame not in ("4a", "4b"), before)}</div></aside>')


FRAMES = [
    (740, "0　现在（对照）", "今天",
     "今天产品的样子：中途消息紧贴在问题下面；步骤是一列圆点；下面一句“正在处理…”；子任务是一张带框的卡片；对话末尾再加一句“要求已收到，将用于当前任务。”"),
    (560, "1　新：刚开始", "新",
     "助手先说一句要做什么，下面只有一行正在做的步骤，前面有符号，文字有一道缓慢扫过的微光。别处不再有“正在处理…”。"),
    (560, "2　新：进行中，中途发了消息", "新",
     "做完的步骤折成一行；中途消息放在它发出的那个时间点，样子和问题一样；不再有“要求已收到”那句话。"),
    (760, "3　新：展开一组步骤", "新",
     "和上一张同一时刻，点开了折起的那一行：每一步一行，前面是种类的符号；网上搜索那一步可以再点开看来源；子任务也是一行。"),
    (780, "4a　新：结束，中途消息留在发出时的位置", "建议",
     "建议用这一种：气泡不动，它前面和后面的过程各折成一行，后一行带总用时，代替“做了 N 步”；点开后那几句话和步骤都还在。答案里有小标题、加粗、代码、链接和表格。"),
    (720, "4b　新：结束，中途消息回到问题下面", "另一种",
     "和 4a 只差一处：中途消息移到问题下面（和今天一样），整个过程只折成一行“用时…”。少一行，但气泡在任务结束时会换位置。"),
    (620, "5　另一个决定：回到底部按钮", "要你单独决定",
     "这是你没有要求过的新控件，要或不要请单独决定：答案还在出字时你往上翻，输入框上方出现一个“↓”，点一下回到最新的位置。"),
]

KEYS = [0, 1, 2, 3, "4a", "4b", 5]

NEW_ITEMS = [
    ("步骤前的符号", "14 px 的线条符号，颜色 --faint。读章（书页）、搜索稿件和记忆（放大镜）、查看记忆（书签）、技能（火花）是产品已有的符号；网上搜索（地球）和打开网页（窗口）是新画的两个。"),
    ("正在做的那一行和微光", "只显示一行正在做的步骤，12 px 灰字；文字颜色在 --muted 和 --faint 之间缓慢扫过，1.8 秒一轮，系统设了“减少动态效果”时不动。原来的“正在处理…”去掉。"),
    ("步骤之间的话", "助手在动手前说的一句，13 px，颜色 --muted，比答案（--ink-soft）浅一级；结束后收进“用时…”那一行里。"),
    ("一组步骤折成一行的写法", "“读了 N 章 · 搜索了 N 次”：只数读章和搜索（稿件、记忆、网上的搜索合在一起数）；一组里两样都没有时写“做了 N 步”。样子沿用现在“做了 N 步”那一行。"),
    ("结束后的一行", "“用时 1 分 12 秒 · 读了 2 章 · 搜索了 3 次”，代替“做了 N 步”。“用时”是新的说法，产品以前没有显示过任务花的时间。"),
    ("来源小牌", "网上搜索那一步可以再点开，下面列出来源：网站名 · 短标题，点一下打开网页。样子照输入框上方的引用小牌（24 px 高、--fill 底、圆角 6、12 px 字），过长的标题截断。"),
    ("子任务改成一行", "现在是带框的卡片；改成和步骤同样的一行，右边写状态（进行中 / 已完成），前面的标记沿用现在的 9 px 圆点（颜色改成和符号一样的 --faint），点一下仍然打开子任务的抽屉。"),
    ("中途消息的位置", "任务进行中，气泡放在发出的时间点（上 12 px、下 18 px 的间距是新的），不再显示“要求已收到，将用于当前任务。”结束后有两种画法：4a（建议）气泡留在原处，前后的过程各折成一行，后一行带总用时；4b 气泡回到问题下面，过程只折成一行。"),
    ("答案里的表格", "没有外框，行与行之间一条 --line 细线；表头 12 px、--muted，下面一条 --line-strong 细线。现在的产品把表格显示成原文字符。"),
    ("答案里的代码", "行内代码是一个小底块：--fill 底、圆角 4、12 px 字。规范里没有等宽字体，这里用的是界面字体。"),
    ("答案里的链接", "字色不变，加一条 --muted 的下划线（和“原对话”的下划线一样）。强调色仍然只给发送按钮。"),
    ("回到底部按钮", "28 px 的圆形按钮，--surface 底、菜单的阴影，箭头用“下移”的符号；在输入框上方 16 px、居中，浮在对话文字上面。这是第 5 张图里那个要单独决定的控件。"),
]


def page() -> str:
    frames = ""
    for index, (height, name, tag, text) in zip(KEYS, FRAMES):
        frames += (f'<p class="cap"><b>{name}</b><em>{tag}</em><span>{text}</span></p>'
                   f'<div class="frame" id="frame-{index}" style="height:{height}px"><div class="workspace">{tree()}{editor()}'
                   f'{panel(index)}<button type="button" class="symbol-button assistant-toggle" aria-label="收起写作助手">'
                   f'{PANEL}</button></div></div>')
    items = "".join(f"<li><b>{name}</b><span>{text}</span></li>" for name, text in NEW_ITEMS)
    # The view of frame 5 is scrolled up: the newest text is below the view.
    script = ('<script>(function(){var c=document.getElementById("conversation-5"),a=document.getElementById("streaming");'
              'c.scrollTop=a.offsetTop-c.offsetTop+106;})();</script>')
    return (f'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>StoryOS 样张 13：任务过程的显示</title>'
            f'<style>{real_css}\n{SAMPLE_CSS}</style><body>'
            f'<h1 class="page-title">样张 13　写作助手：任务过程怎么显示</h1>'
            f'<p class="page-lead">七张图从上到下：第 0 张是今天的产品，第 1 到 4 张是新的画法（结束状态有 4a、4b 两种，请选一种），第 5 张是一个要你单独决定的新按钮。'
            f'每张都是真实的工作区和真实的样式，窗口宽 1440 时写作助手这一栏就是这个宽度。最下面列出我加的、规范里还没有的东西，你可以逐条拒绝。</p>'
            f'{frames}'
            f'<section class="new-list"><h2>我加的、规范里还没有的东西</h2><p>每一条都可以单独拒绝。其余的颜色、字号、圆角、间距、气泡、操作行、记忆行、输入框都是规范里现成的。</p>'
            f'<ol>{items}</ol></section>{script}</body></html>')


OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(page())
print(OUT, OUT.stat().st_size)
