"""X（Twitter）貼文匯入（ticket 22）。

X 的貼文頁要跑 JavaScript 才有內容，直接抓只拿到空殼，所以改問公開的 JSON 服務，照順序：
1. FxTwitter（api.fxtwitter.com）：FxEmbed 專案的公開 API（MIT 開源）。有全文、作者、精確到秒的發文時間、被引用的貼文。
2. vxTwitter（api.vxtwitter.com）：BetterTwitFix 專案的公開 API。欄位和 1 差不多。
3. X 官方 oEmbed（publish.twitter.com）：只有內文、作者和「March 21, 2006」這種日期，沒有時刻，發布時間記成不明。
三個都是第三方或 X 自己的服務，可能改版或停掉；全部失敗就回錯誤，讓使用者改成手動貼全文。
送出去的只有貼文網址裡的帳號和編號，不帶使用者的任何資料。回來的 JSON 只取用得到的欄位，長度都有上限。
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from html.parser import HTMLParser
from urllib.parse import quote, urlsplit

from . import fetch

SOURCE = "x"                         # 抓取規則的每小時上限用這個來源名（三個服務共用）
ACCEPT = ("application/json",)
HOSTS = frozenset({"x.com", "www.x.com", "mobile.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"})
MAX_TEXT = 40_000                    # 一則貼文（含長文）最多收幾個字
MAX_NAME = 100
TITLE_CHARS = 80                     # 用第一段當標題時最多幾個字
_PATH = re.compile(r"^/(?:([A-Za-z0-9_]{1,15})|i(?:/web)?)/status(?:es)?/(\d{1,20})(?:/.*)?$")
_HANDLE = re.compile(r"^[A-Za-z0-9_]{1,15}$")


def match(url: str) -> tuple[str, str] | None:
    """X 貼文網址的 (帳號, 貼文編號)；/i/status/<id> 這種沒有帳號的，帳號是 ""。不是貼文網址回 None。"""
    parts = urlsplit(url)
    if (parts.hostname or "").lower() not in HOSTS:
        return None
    m = _PATH.match(parts.path)
    if not m:
        return None
    handle = m.group(1) or ""
    return ("" if handle.lower() == "i" else handle), m.group(2)


def post_url(handle: str, post_id: str) -> str:
    return f"https://x.com/{handle}/status/{post_id}" if handle else f"https://x.com/i/status/{post_id}"


def _str(value, limit: int) -> str:
    return value.strip()[:limit] if isinstance(value, str) else ""


def _handle(value) -> str:
    v = _str(value, 15)
    return v if _HANDLE.match(v) else ""


def _when(ts) -> str | None:
    if isinstance(ts, bool) or not isinstance(ts, (int, float)) or not 0 < ts < 10**11:
        return None
    return datetime.fromtimestamp(int(ts), timezone.utc).isoformat()


def _post(text: str, name: str, handle: str, published: str | None, raw: str = "") -> dict | None:
    if not text or not handle:
        return None
    return {"text": text, "name": name or handle, "handle": handle, "published_at": published, "published_raw": raw,
            "quote": None}


def _from_fx(data) -> dict | None:
    t = data.get("tweet") if isinstance(data, dict) else None
    if not isinstance(t, dict):
        return None

    def one(node) -> dict | None:
        if not isinstance(node, dict):
            return None
        a = node.get("author") if isinstance(node.get("author"), dict) else {}
        text = _str(node.get("text"), MAX_TEXT)
        art = node.get("article") if isinstance(node.get("article"), dict) else None
        if art and not text:  # X 長文（Articles）：API 只給標題和預覽
            text = "\n\n".join(x for x in (_str(art.get("title"), 300), _str(art.get("preview_text"), MAX_TEXT)) if x)
        return _post(text, _str(a.get("name"), MAX_NAME), _handle(a.get("screen_name")), _when(node.get("created_timestamp")))

    main = one(t)
    if main:
        main["quote"] = one(t.get("quote"))
    return main


def _from_vx(data) -> dict | None:
    if not isinstance(data, dict):
        return None

    def one(node) -> dict | None:
        if not isinstance(node, dict):
            return None
        return _post(_str(node.get("text"), MAX_TEXT), _str(node.get("user_name"), MAX_NAME),
                     _handle(node.get("user_screen_name")), _when(node.get("date_epoch")))

    main = one(data)
    if main:
        main["quote"] = one(data.get("qrt"))
    return main


class _Blockquote(HTMLParser):
    """oEmbed 的 html：<blockquote><p>內文（<br> 換行）</p>&mdash; 名字 (@帳號) <a>日期</a></blockquote>。"""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.in_p = self.in_a = False
        self.text: list[str] = []
        self.links: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag == "p":
            self.in_p = True
        elif tag == "br" and self.in_p:
            self.text.append("\n")
        elif tag == "a" and not self.in_p:
            self.in_a = True
            self.links.append("")

    def handle_endtag(self, tag):
        if tag == "p":
            self.in_p = False
        elif tag == "a":
            self.in_a = False

    def handle_data(self, data):
        if self.in_p:
            self.text.append(data)
        elif self.in_a and self.links:
            self.links[-1] += data


def _from_oembed(data) -> dict | None:
    if not isinstance(data, dict):
        return None
    page = _Blockquote()
    try:
        page.feed(_str(data.get("html"), 4 * MAX_TEXT))
        page.close()
    except Exception:  # noqa: BLE001 壞掉的 html：當成沒有內文
        return None
    author_url = _str(data.get("author_url"), 200)
    handle = _handle(author_url.rstrip("/").rsplit("/", 1)[-1]) if author_url else ""
    raw = page.links[-1].strip()[:100] if page.links else ""
    return _post("".join(page.text).strip()[:MAX_TEXT], _str(data.get("author_name"), MAX_NAME), handle, None, raw)


def _services(handle: str, post_id: str) -> list[tuple[str, object]]:
    path = f"{handle or 'i'}/status/{post_id}"
    canonical = quote(post_url(handle, post_id), safe="")
    return [(f"https://api.fxtwitter.com/{path}", _from_fx),
            (f"https://api.vxtwitter.com/{path}", _from_vx),
            (f"https://publish.twitter.com/oembed?url={canonical}&omit_script=1&dnt=true", _from_oembed)]


def paragraphs(post: dict) -> list[str]:
    """內文一行一段（貼文常用單一換行分項）；被引用的貼文接在最後一段：「↪ @帳號: 內文」。"""
    out = [line.strip() for line in post["text"].split("\n") if line.strip()]
    q = post.get("quote")
    if q:
        out.append(f"↪ @{q['handle']}: " + " ".join(line.strip() for line in q["text"].split("\n") if line.strip()))
    return out


def title(post: dict) -> str:
    """貼文沒有標題：用第一段，太長就截到 TITLE_CHARS 字。"""
    first = next(iter(paragraphs(post)), "")
    return first if len(first) <= TITLE_CHARS else first[:TITLE_CHARS - 1].rstrip() + "…"


def get(handle: str, post_id: str, **fetch_options) -> dict:
    """照順序問三個服務，回第一個拿到內文的結果（加上 via、url）。全部失敗丟最後一個 FetchError（沒有就是 upstream）。"""
    last: fetch.FetchError | None = None
    for api, parse in _services(handle, post_id):
        try:
            got = fetch.fetch(api, source=SOURCE, accept=ACCEPT, **fetch_options)
            data = json.loads(got.body.decode("utf-8", "replace"))
        except fetch.FetchError as e:
            last = e
            continue
        except ValueError:
            last = fetch.FetchError("upstream")
            continue
        post = parse(data)
        if post:
            post["via"] = urlsplit(api).hostname
            post["url"] = post_url(post["handle"], post_id)
            return post
        last = last or fetch.FetchError("upstream")
    raise last or fetch.FetchError("upstream")
