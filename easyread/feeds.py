"""新聞 RSS（ticket 19）：使用者維護的 RSS / Atom 清單，排程器每 INTERVAL 秒抓一輪，新文章走 ingest.from_url 匯入
（之後照常自動翻譯、排進 AI 分類，額度保護也照常）。

- 清單和每個 feed 的狀態存在本機帳本（SQLite）：上次成功、上次嘗試、連續失敗次數、最後一次的錯誤類別。
- 處理過的文章記在 feed_seen，下一輪不再抓。暫時性的錯誤（逾時、網路、上游、抓取上限）不算處理過，
  下一輪重試，最多 MAX_LINK_ATTEMPTS 次。
- 新加的 feed 第一輪只匯入最新的 FIRST_POLL_NEW 則，其他的標成處理過，不一次灌進整個存檔。
- 上限：每一輪最多匯入 MAX_NEW_PER_ROUND 則（匯入和手動貼連結共用每小時的抓取上限，要留空間給使用者）、
  最多跑 ROUND_BUDGET 秒；feed 本身最多讀 MAX_FEED_BYTES、解析 MAX_ENTRIES 則；清單最多 MAX_FEEDS 個；
  feed_seen 每個 feed 最多留 MAX_SEEN 筆。
- XML 有 DOCTYPE / ENTITY 宣告就不解析（防實體展開）。
- 錯誤只存類別（fetch 的 kind，或 bad_feed / internal），不存上游原文；log 也只記類別。
"""
from __future__ import annotations

import hashlib
import threading
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

from . import fetch, ingest, ledger
from .i18n import tr
from .log import log

PREFIX = "/api/feeds"
INTERVAL = 15 * 60.0          # 多久抓一輪（spec：預設每 15 分鐘）
SOURCE = "rss"                # 抓 feed 本身的每小時上限用這個來源名（文章頁面走 ingest 的 "news"）
ACCEPT = ("application/rss+xml", "application/atom+xml", "application/rdf+xml", "application/xml", "text/xml",
          "text/html", "text/plain", "application/octet-stream")  # 不少網站用 text/html 或 octet-stream 回 feed
MAX_FEEDS = 200
MAX_FEED_BYTES = 2 * 1024 * 1024
MAX_ENTRIES = 100             # 每個 feed 最多看幾則（照 feed 裡的順序，通常是新的在前）
MAX_NEW_PER_ROUND = 8         # 每一輪最多匯入幾則新文章
FIRST_POLL_NEW = 5            # 新加的 feed 第一輪匯入幾則
MAX_LINK_ATTEMPTS = 3         # 一則文章遇到暫時性錯誤時最多試幾次
MAX_SEEN = 2000               # 每個 feed 的 feed_seen 最多留幾筆（舊的先刪）
ROUND_BUDGET = 10 * 60.0      # 一輪最多跑多久（秒）
MAX_URL = 2000
MAX_TITLE = 200
MAX_BODY = 4096               # API 的 body 上限
TRANSIENT = frozenset({"timeout", "network", "upstream", "over_limit", "busy"})
LIMITS = fetch.Limits(max_bytes=MAX_FEED_BYTES, max_items=MAX_ENTRIES, retries=1, per_hour=4 * MAX_FEEDS)

SCHEMA = """
-- 使用者的 RSS / Atom 清單和每個 feed 的狀態（ticket 19）。error 只放錯誤類別。
CREATE TABLE IF NOT EXISTS feeds (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  added_at TEXT NOT NULL,
  last_attempt TEXT,
  last_success TEXT,
  failures INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  primed INTEGER NOT NULL DEFAULT 0
);
-- 每個 feed 處理過的文章連結：done = 1 不再抓；done = 0 是暫時性錯誤，attempts 到上限就改成 done。
CREATE TABLE IF NOT EXISTS feed_seen (
  feed_id TEXT NOT NULL,
  link TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  item_id TEXT,
  result TEXT,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (feed_id, link)
);
CREATE INDEX IF NOT EXISTS feed_seen_age ON feed_seen (feed_id, seen_at);
"""


class FeedError(Exception):
    """新增 / 操作 feed 失敗：kind 是固定類別，message 是固定訊息。"""

    def __init__(self, kind: str, message: str, field: str = "url"):
        super().__init__(kind)
        self.kind = kind
        self.message = message
        self.field = field


class NotFound(Exception):
    pass


def _bad_feed() -> FeedError:
    return FeedError("bad_feed", tr("這個網址不是 RSS 或 Atom feed。"))


# ---------- 解析 ----------
def _local(tag) -> str:
    return tag.rsplit("}", 1)[-1].lower() if isinstance(tag, str) else ""


def _child(el, name: str):
    for c in el:
        if _local(c.tag) == name:
            return c
    return None


def _text(el, name: str) -> str:
    c = _child(el, name)
    return " ".join("".join(c.itertext()).split()) if c is not None else ""


def _time(value: str) -> str | None:
    """RSS 的 RFC 822 時間或 Atom 的 ISO 8601；要帶時區才算數（跟 ingest 一樣）。"""
    value = (value or "").strip()[:64]
    if not value:
        return None
    found = ingest.parse_time(value)
    if found:
        return found
    try:
        dt = parsedate_to_datetime(value)
    except (TypeError, ValueError, IndexError):
        return None
    return dt.isoformat() if dt is not None and dt.tzinfo is not None else None


def _link(entry) -> str:
    for c in entry:
        if _local(c.tag) != "link":
            continue
        href = (c.get("href") or "").strip()
        if href and (c.get("rel") or "alternate") == "alternate":
            return href
        text = (c.text or "").strip()
        if text:
            return text
    guid = _child(entry, "guid")
    if guid is not None and (guid.get("isPermaLink") or "true").lower() == "true" and (guid.text or "").strip().startswith("http"):
        return guid.text.strip()
    return ""


def parse(body: bytes) -> dict:
    """RSS 2.0、RSS 1.0（RDF）、Atom。回傳 {"title", "entries": [{"link", "title", "published"}]}；不是 feed 就丟 FeedError。"""
    head = body[:4096].lower()
    if b"<!doctype" in head or b"<!entity" in body.lower():
        raise _bad_feed()
    try:
        root = ET.fromstring(body)
    except (ET.ParseError, ValueError):
        raise _bad_feed() from None
    kind = _local(root.tag)
    if kind == "rss":
        channel = _child(root, "channel")
        if channel is None:
            raise _bad_feed()
        title, entries = _text(channel, "title"), [c for c in channel if _local(c.tag) == "item"]
    elif kind == "rdf":
        channel = _child(root, "channel")
        title, entries = (_text(channel, "title") if channel is not None else ""), [c for c in root if _local(c.tag) == "item"]
    elif kind == "feed":
        title, entries = _text(root, "title"), [c for c in root if _local(c.tag) == "entry"]
    else:
        raise _bad_feed()
    out = []
    for e in entries[:MAX_ENTRIES]:
        link = _link(e)
        if not link.startswith(("http://", "https://")) or len(link) > MAX_URL:
            continue
        published = _time(_text(e, "pubdate") or _text(e, "published") or _text(e, "date") or _text(e, "updated"))
        out.append({"link": link, "title": _text(e, "title")[:MAX_TITLE], "published": published})
    return {"title": title[:MAX_TITLE], "entries": out}


# ---------- 資料庫 ----------
class Store:
    def __init__(self, index: ledger.Index):
        self.index = index
        with index.read() as db:
            db.executescript(SCHEMA)

    def list(self) -> list[dict]:
        with self.index.read() as db:
            rows = db.execute("SELECT * FROM feeds ORDER BY added_at, id").fetchall()
        return [dict(r) for r in rows]

    def get(self, feed_id: str) -> dict:
        with self.index.read() as db:
            row = db.execute("SELECT * FROM feeds WHERE id=?", (feed_id,)).fetchone()
        if row is None:
            raise NotFound(feed_id)
        return dict(row)

    def add(self, url: str, title: str) -> dict:
        fid = feed_id(url)
        with self.index.write() as db:
            if db.execute("SELECT 1 FROM feeds WHERE id=?", (fid,)).fetchone():
                raise FeedError("exists", tr("這個 RSS 已經在清單裡了。"))
            if db.execute("SELECT COUNT(*) FROM feeds").fetchone()[0] >= MAX_FEEDS:
                raise FeedError("too_many", tr("RSS 清單最多 {n} 個。", n=MAX_FEEDS))
            db.execute("INSERT INTO feeds (id, url, title, added_at) VALUES (?, ?, ?, ?)", (fid, url, title, self.index.now()))
        return self.get(fid)

    def remove(self, feed_id_: str) -> None:
        with self.index.write() as db:
            if not db.execute("DELETE FROM feeds WHERE id=?", (feed_id_,)).rowcount:
                raise NotFound(feed_id_)
            db.execute("DELETE FROM feed_seen WHERE feed_id=?", (feed_id_,))

    def attempted(self, fid: str, error: str | None, title: str = "") -> None:
        now = self.index.now()
        with self.index.write() as db:
            if error:
                db.execute("UPDATE feeds SET last_attempt=?, failures=failures+1, error=? WHERE id=?", (now, error, fid))
            else:
                db.execute("UPDATE feeds SET last_attempt=?, last_success=?, failures=0, error=NULL, primed=1,"
                           " title=CASE WHEN ?<>'' THEN ? ELSE title END WHERE id=?", (now, now, title, title, fid))

    def seen(self, fid: str, links: list[str]) -> dict[str, dict]:
        if not links:
            return {}
        with self.index.read() as db:
            rows = db.execute(f"SELECT link, done, attempts FROM feed_seen WHERE feed_id=? AND link IN ({','.join('?' * len(links))})",
                              (fid, *links)).fetchall()
        return {r["link"]: dict(r) for r in rows}

    def mark(self, fid: str, link: str, *, done: bool, result: str, item_id: str | None = None) -> None:
        now = self.index.now()
        with self.index.write() as db:
            db.execute("INSERT INTO feed_seen (feed_id, link, done, attempts, item_id, result, seen_at) VALUES (?, ?, ?, 1, ?, ?, ?)"
                       " ON CONFLICT (feed_id, link) DO UPDATE SET done=excluded.done, attempts=feed_seen.attempts+1,"
                       " item_id=COALESCE(excluded.item_id, feed_seen.item_id), result=excluded.result, seen_at=excluded.seen_at",
                       (fid, link, int(done), item_id, result, now))
            db.execute("UPDATE feed_seen SET done=1 WHERE feed_id=? AND link=? AND attempts>=?", (fid, link, MAX_LINK_ATTEMPTS))

    def prune(self, fid: str) -> None:
        with self.index.write() as db:
            db.execute("DELETE FROM feed_seen WHERE feed_id=? AND rowid NOT IN"
                       " (SELECT rowid FROM feed_seen WHERE feed_id=? ORDER BY seen_at DESC LIMIT ?)", (fid, fid, MAX_SEEN))


_STORES: dict[Path, Store] = {}
_STORES_LOCK = threading.Lock()
_RUN_LOCK = threading.Lock()  # 排程器和「立即重試」不同時抓


def store(app) -> Store:
    path = Path(getattr(app, "ledger_path", None) or ledger.default_path())
    with _STORES_LOCK:
        if path not in _STORES:
            _STORES[path] = Store(ledger.shared(path, create=True))
        return _STORES[path]


def feed_id(url: str) -> str:
    return "f" + hashlib.sha256(url.encode("utf-8")).hexdigest()[:11]


def _clean_url(raw) -> str:
    if not isinstance(raw, str) or not raw.strip() or len(raw) > MAX_URL:
        raise FeedError("bad_input", tr("請貼上 RSS 網址。"))
    url = raw.strip()
    if "://" not in url:  # 只貼了網域和路徑：補 https；別的 scheme 交給 check_url 擋
        url = "https://" + url
    try:
        fetch.check_url(url)  # 只看格式；位址在真正連線時才檢查（fetch._PinnedConnection）
    except fetch.FetchError:
        raise FeedError("bad_input", tr("網址不正確或不允許。")) from None
    return url


def _get(app, url: str) -> dict:
    opts = dict(getattr(app, "fetch_options", None) or {})
    got = fetch.fetch(url, source=SOURCE, accept=ACCEPT, limits=LIMITS, **opts)
    return parse(got.body)


# ---------- 匯入 ----------
def _import(app, link: str, published: str | None) -> tuple[bool, str, str | None]:
    """匯入一則；回傳 (算不算處理完, 結果類別, item_id)。已經在資料庫裡的不重抓。"""
    try:
        existing = ingest._existing(app, ingest.normalize(link))
    except ingest.IngestError:
        return True, "bad_input", None
    if existing is not None:
        return True, "exists", existing.id
    try:
        result = ingest.from_url(app, link, feed_time=published)
    except ingest.IngestError as e:
        return e.kind not in TRANSIENT, e.kind, None
    except Exception as e:  # noqa: BLE001 一則壞掉不擋整輪；log 只記類型
        log.warning("rss import failed %s", type(e).__name__)
        return False, "internal", None
    return True, str(result.get("status") or "created"), result.get("id")


def poll_one(app, feed: dict, budget: list[int], deadline: float, clock=time.monotonic) -> dict:
    """抓一個 feed，匯入新文章（共用 budget[0] 的匯入額度）。回傳 {"imported", "error"}。"""
    s = store(app)
    try:
        parsed = _get(app, feed["url"])
    except fetch.FetchError as e:
        log.warning("rss feed %s %s", feed["id"], e.log_line())
        s.attempted(feed["id"], e.kind)
        return {"imported": 0, "error": e.kind}
    except FeedError as e:
        s.attempted(feed["id"], e.kind)
        return {"imported": 0, "error": e.kind}
    entries = parsed["entries"]
    seen = s.seen(feed["id"], [e["link"] for e in entries])
    fresh = [e for e in entries if not seen.get(e["link"], {}).get("done")]
    if not feed.get("primed"):  # 第一輪只拿最新的幾則，其他的標成處理過
        keep = sorted(fresh, key=lambda e: e["published"] or "", reverse=True)[:FIRST_POLL_NEW]
        for e in fresh:
            if e not in keep:
                s.mark(feed["id"], e["link"], done=True, result="skipped")
        fresh = keep
    imported = 0
    for e in fresh:
        if budget[0] <= 0 or clock() > deadline:
            break
        done, result, item_id = _import(app, e["link"], e["published"])
        if result not in ("exists", "bad_input"):
            budget[0] -= 1
        imported += result in ("created", "updated")
        s.mark(feed["id"], e["link"], done=done, result=result, item_id=item_id)
    s.attempted(feed["id"], None, parsed["title"])
    s.prune(feed["id"])
    return {"imported": imported, "error": None}


def run(app, clock=time.monotonic) -> dict:
    """排程器每一輪呼叫：依序抓每個 feed。一個 feed 失敗不擋其他的；整輪失敗才丟例外（排程器不記成功）。"""
    if not _RUN_LOCK.acquire(blocking=False):
        return {"skipped": True}
    try:
        deadline = clock() + ROUND_BUDGET
        budget = [MAX_NEW_PER_ROUND]
        out = {"feeds": 0, "imported": 0, "failed": 0}
        for feed in store(app).list():
            if clock() > deadline:
                break
            r = poll_one(app, feed, budget, deadline, clock)
            out["feeds"] += 1
            out["imported"] += r["imported"]
            out["failed"] += bool(r["error"])
        return out
    finally:
        _RUN_LOCK.release()


# ---------- API ----------
def _public(feed: dict) -> dict:
    return {k: feed.get(k) for k in ("id", "url", "title", "added_at", "last_attempt", "last_success", "failures", "error")} | {
        "error_message": _error_message(feed.get("error")),
        "next_at": _next_at(feed)}


def _error_message(kind: str | None) -> str:
    if not kind:
        return ""
    if kind == "bad_feed":
        return _bad_feed().message
    if kind in fetch.KINDS:
        return fetch.FetchError(kind).message
    return tr("抓取失敗")


def _next_at(feed: dict) -> str | None:
    last = feed.get("last_attempt")
    if not last:
        return None
    try:
        at = ledger.parse_time(last).timestamp() + INTERVAL
    except ValueError:
        return None
    return datetime.fromtimestamp(at, timezone.utc).isoformat()


def handles(path: str) -> bool:
    return path == PREFIX or path.startswith(PREFIX + "/")


def api_get(app, path: str) -> dict | None:
    if path != PREFIX:
        return None
    return {"feeds": [_public(f) for f in store(app).list()], "interval": INTERVAL, "max": MAX_FEEDS}


def api_post(app, path: str, data) -> dict | None:
    """POST /api/feeds {"url"}：先抓一次確認是 feed 再加；/api/feeds/<id>/remove；/api/feeds/<id>/retry（立即抓這個 feed）。"""
    if not isinstance(data, dict):
        raise FeedError("bad_input", tr("資料格式不對。"))
    s = store(app)
    if path == PREFIX:
        url = _clean_url(data.get("url"))
        try:
            parsed = _get(app, url)
        except fetch.FetchError as e:
            raise FeedError(e.kind, e.message) from None
        return {"feed": _public(s.add(url, parsed["title"])), "entries": len(parsed["entries"])}
    parts = path[len(PREFIX) + 1:].split("/")
    if len(parts) != 2 or parts[1] not in ("remove", "retry"):
        return None
    fid, action = parts
    feed = s.get(fid)
    if action == "remove":
        s.remove(fid)
        return {"removed": fid}
    if not _RUN_LOCK.acquire(blocking=False):
        raise FeedError("busy", tr("正在抓取，請稍後再試。"), field="")
    try:
        r = poll_one(app, feed, [MAX_NEW_PER_ROUND], time.monotonic() + ROUND_BUDGET)
    finally:
        _RUN_LOCK.release()
    return {"feed": _public(s.get(fid)), "imported": r["imported"]}
