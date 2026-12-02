"""不同媒體報導同一件事時合併成一個 Story（ticket 20）。

怎麼判斷：匯入時拿這則的標題，跟前後 WINDOW 小時內、別的網站的文章標題比，
相似度（中文看相鄰兩字、英文看單字，Dice 係數）達到 THRESHOLD 就移進那則的 Story。
門檻偏嚴：通訊社稿被各家轉載（標題幾乎一樣）一定合併；同一件事各家自己下標題的，常常比不到，留著各自一則。
寧可少合併：合錯了會把兩件事藏成一件，少合併只是多看到一次。

同一個網站的文章不合併：同站的系列標題（每日盤勢、強勢股特報）長得很像，但是不同的事。
發布時間不明的文章不參與：沒有時間就沒辦法說是「同一時間」的報導。
"""
from __future__ import annotations

import logging
import re
import sqlite3
import unicodedata
from urllib.parse import urlsplit

from . import ledger

log = logging.getLogger(__name__)

THRESHOLD = 0.6        # 標題相似度門檻（Dice 係數）
WINDOW = 24 * 3600     # 前後多少秒內的報導才比
MIN_TOKENS = 4         # 標題太短（特徵太少）不比，免得短標題碰巧相似
MAX_CANDIDATES = 2000  # 一次最多比幾則（時間最接近的優先）
MAX_TITLE = 400        # 標題最多看幾個字

_CJK = re.compile(r"[一-鿿]+")  # i18n-ok 中文字元範圍（U+4E00–U+9FFF）
_WORD = re.compile(r"[a-z0-9]+(?:[.,][0-9]+)?%?")
_STOP = frozenset("a an the of to in on for and or is are be as at by with from that this it its after over new says say said will".split())


def tokens(title: str) -> set[str]:
    """標題的特徵：中文取相鄰兩字（只有一個字的取那個字），英文和數字取單字（去掉常見虛詞）。"""
    text = unicodedata.normalize("NFKC", title or "")[:MAX_TITLE].lower()
    out: set[str] = set()
    for run in _CJK.findall(text):
        if len(run) == 1:
            out.add(run)
        out.update(run[i:i + 2] for i in range(len(run) - 1))
    for word in _WORD.findall(_CJK.sub(" ", text)):
        if word not in _STOP and (len(word) > 1 or word.isdigit()):
            out.add(word)
    return out


def similarity(a: set[str], b: set[str]) -> float:
    return 2 * len(a & b) / (len(a) + len(b)) if a and b else 0.0


def source_of(meta: dict) -> str:
    """哪個網站：有網址看主機（去掉 www.），沒有網址看來源名稱。都沒有回空字串。"""
    url = str(meta.get("source_url") or meta.get("url") or "")
    host = (urlsplit(url).hostname or "") if url.startswith(("http://", "https://")) else ""
    if host:
        return host.removeprefix("www.")
    return str(meta.get("publisher") or "").strip().lower()


def link(index: ledger.Index, item_id: str, meta: dict) -> str | None:
    """記下這則的標題特徵，找得到同一件事就移進那個 Story。回傳移進去的 Story ID；沒有移回 None。
    只在這則還是自己一個 Story 時找（已經合在一起的不動）。發布時間不明、來源不明、標題太短的不記也不找。"""
    published = meta.get("published_at") or ""
    source = source_of(meta)
    words = tokens(str(meta.get("title_en") or meta.get("title_zh") or ""))
    if not published or not source or len(words) < MIN_TOKENS:
        return None
    at = ledger.parse_time(published, "published_at").timestamp()
    with index.write() as db:
        db.execute("INSERT INTO story_keys VALUES (?,?,?,?) ON CONFLICT(item_id) DO UPDATE SET "
                   "source=excluded.source, at=excluded.at, tokens=excluded.tokens",
                   (item_id, source, at, " ".join(sorted(words))))
    with index.read() as db:
        mine = db.execute("SELECT story_id FROM item_story WHERE item_id=?", (item_id,)).fetchone()
        if not mine or db.execute("SELECT COUNT(*) FROM item_story WHERE story_id=?", (mine["story_id"],)).fetchone()[0] != 1:
            return None
        rows = db.execute("SELECT k.item_id, k.at, k.tokens, s.story_id FROM story_keys k JOIN item_story s ON s.item_id=k.item_id "
                          "WHERE k.at BETWEEN ? AND ? AND k.source<>? AND k.item_id<>? ORDER BY ABS(k.at-?), k.item_id LIMIT ?",
                          (at - WINDOW, at + WINDOW, source, item_id, at, MAX_CANDIDATES)).fetchall()
    best = None
    for row in rows:
        score = similarity(words, set(row["tokens"].split()))
        if score >= THRESHOLD and (best is None or score > best[0]):
            best = (score, row["story_id"])
    if best is None:
        return None
    return best[1] if index.join_story(item_id, best[1]) else None


def record(index: ledger.Index, item_id: str, meta: dict) -> str | None:
    """匯入時呼叫：同 link，但資料庫出錯或時間壞掉不擋匯入，只寫 log（ID 和錯誤類型）。"""
    try:
        return link(index, item_id, meta)
    except (OSError, ValueError, sqlite3.Error) as e:
        log.warning("找同一件事失敗 item=%s %s", item_id, type(e).__name__)
        return None
