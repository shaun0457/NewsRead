"""資料庫頁的頂端導覽（ticket 155）：和其他頁同一組連結，放不下時只先收重複的入口。"""
import re
from pathlib import Path

WEB = Path(__file__).resolve().parent.parent / "easyread" / "web"
LINKS = ["/", "/today", "/calendar", "/entities", "/usage", "/settings"]
PAGES = {
    "library.html": "/",
    "today.html": "/today",
    "calendar.html": "/calendar",
    "entities.html": "/entities",
    "usage.html": "/usage",
    "settings.html": "/settings",
    "theme.html": None,
}


def _nav(page):
    html = (WEB / page).read_text(encoding="utf-8")
    m = re.search(r'<nav class="nav"[^>]*>(.*?)</nav>', html, re.S)
    assert m, page + " has no top nav"
    return re.findall(r'<a href="([^"]+)"( aria-current="page")?>', m.group(1))


def test_every_page_has_the_same_top_nav():
    for page, current in PAGES.items():
        links = _nav(page)
        assert [h for h, _ in links] == LINKS, page
        assert [h for h, cur in links if cur] == ([current] if current else []), page


def test_library_nav_collapses_duplicates_first():
    css = (WEB / "css" / "library.css").read_text(encoding="utf-8")
    mid = re.search(r"@media \(max-width: 1320px\) \{(.*?)\n\}", css, re.S).group(1)
    # 用量、設定另有額度膠囊和齒輪鈕；資料庫、今日新聞、追蹤對象不收
    assert '.topbar .nav a[href="/usage"], .topbar .nav a[href="/settings"] { display: none; }' in mid
    assert 'href="/today"' not in mid and 'href="/entities"' not in mid
    assert "@media (max-width: 760px) { .topbar .nav { display: none; } }" in css
    # 只收 AI 膠囊：更新提示（update.js 的 engine-chip update-chip）在窄螢幕也要看得到
    assert "#engineChip:not(.bad) { display: none; }" in mid
    rules = re.sub(r"/\*.*?\*/", "", mid, flags=re.S)
    assert not re.search(r"\.engine-chip[^{]*\{[^}]*display: none", rules)
    # 搜尋框裡的 input 不能撐出框外蓋到右邊的按鈕
    assert re.search(r"\.topbar \.search input \{[^}]*min-width: 0;", css)


def test_narrow_library_header_hides_the_wordmark_but_keeps_the_n_mark():  # ticket 173
    css = (WEB / "css" / "library.css").read_text(encoding="utf-8")
    mid = re.search(r"@media \(max-width: 960px\) \{(.*?)\n\}", css, re.S).group(1)
    rules = re.sub(r"/\*.*?\*/", "", mid, flags=re.S)
    hidden = [sel for sel, body in re.findall(r"([^{}]+)\{([^}]*)\}", rules) if "display: none" in body]
    brand = [s.strip() for sel in hidden for s in sel.split(",") if ".brand" in s]
    # 只藏字標；選到 span 或 .mark 會把 N 標誌一起藏掉，頂欄的連結就空了
    assert brand == [".topbar .brand .word"], brand
    html = (WEB / "library.html").read_text(encoding="utf-8")
    assert '<span class="mark" aria-hidden="true">N</span><span class="word">NewsRead</span>' in html


def test_import_button_keeps_a_name_when_only_the_icon_shows():
    html = (WEB / "library.html").read_text(encoding="utf-8")
    assert '<button class="btn accent" id="importBtn" aria-label="匯入 PDF" title="匯入 PDF">' in html
