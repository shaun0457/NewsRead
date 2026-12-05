"""大事月曆（ticket 186）：Fed 的 FOMC 利率會議、台灣央行理監事聯席會議的日期。

- 排程器每天抓一次（refresh）：Fed 官網的 FOMC 日程頁；央行新聞稿列表前兩頁裡，標題是「…年中央銀行理監事聯席會議預定日期」的那篇
  （央行每年 12 月公布隔年的日期）。都走 fetch.fetch（只連公開位址、有逾時和大小上限）。
- 解析出來的存在書庫根目錄的 CALENDAR_FILE。某個來源抓不到或解析不出來：保留上次存的；那一年從來沒抓到過，就用內建的 BUILTIN
  （2026-12-05 從兩個官網抄下來的）。抓到的年份蓋過內建的同一年。
- GET /api/calendar?month=YYYY-MM（api_get）：那個月畫成月曆時看得到的日子（前後補滿週日到週六）裡的事件、
  每天的新聞則數（item_days：發布日期，時間不明的用匯入日期，台北時間）、兩個來源上次檢查的時間、今天（台北日期）。
- Fed 的決議在會議最後一天美東 14:00 公布；決議時間用美國的日光節約規則（2007 年起）換算成帶時差的時間。
  央行只公布開會日期（下午開會、會後記者會），沒有決議時刻，decision_at 是 None。
"""
from __future__ import annotations

import re
import sqlite3
from datetime import date, datetime, timedelta, timezone
from html import unescape
from pathlib import Path

from . import fetch, ledger
from .entities import EntityError
from .i18n import tr
from .log import log
from .store import dir_lock, read_json, write_json_atomic

SOURCE = "calendar"                   # 抓取規則的每小時上限用這個來源名
INTERVAL = 24 * 3600.0                # 排程器多久檢查一次（秒）
CALENDAR_FILE = ".calendar-events.json"  # 書庫根目錄；開頭是點，書庫清單不會把它當成一則
FOMC_URL = "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"
CBC_LISTS = ("https://www.cbc.gov.tw/tw/lp-302-1.html", "https://www.cbc.gov.tw/tw/lp-302-1-2-20.html")
CBC_HOST = "https://www.cbc.gov.tw"
KINDS = ("fomc", "cbc")
MAX_EVENTS = 200                      # 存檔裡最多幾個事件（兩個來源合計）
MAX_PER_PAGE = 60                     # 一頁最多解析出幾個事件
MAX_RELEASES = 3                      # 央行列表裡最多跟進幾篇「預定日期」新聞稿
COUNT_TIMEOUT = 2.0                   # 讀每天新聞則數最多等資料庫鎖幾秒
MAX_COUNT_ROWS = 20000                # 算每天新聞則數最多看幾筆紀錄（一個月畫面約 42 天）
TAIPEI = timezone(timedelta(hours=8))
LIMITS = fetch.Limits(retries=0)      # 不在一次裡重試：失敗交給排程器過 RETRY_AFTER 再跑
DECISION_HOUR = 14                    # FOMC 決議公布：美東 14:00
_MONTHS = {m: i for i, m in enumerate(("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"), 1)}
_FOMC_YEAR = re.compile(r"(\d{4}) FOMC Meetings")
_FOMC_MEETING = re.compile(r"fomc-meeting__month[^>]*>\s*<strong>([^<]{3,40})</strong>.*?fomc-meeting__date[^>]*>([^<]{1,60})<", re.S)
_DAYS = re.compile(r"(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?")
_CBC_TITLE = re.compile(r"(\d{3})\s*年\s*中央銀行理監事聯席會議預定日期")  # i18n-ok 央行新聞稿的標題
_CBC_LINK = re.compile(r'<a[^>]+href="(/tw/cp-302-[0-9a-z-]{1,60}\.html)"[^>]*>(.{0,400}?)</a>', re.S | re.I)
_TAG = re.compile(r"<[^>]{0,2000}>")
_MONTH_PARAM = re.compile(r"(\d{4})-(\d{2})", re.A)  # re.A：全形數字不算

# 2026-12-05 從 Fed 的 FOMC 日程頁和央行「115年中央銀行理監事聯席會議預定日期」新聞稿抄下來的；* 是有經濟預測（SEP）的那幾次
_BUILTIN_FOMC = {2026: ["01-27/01-28", "03-17/03-18*", "04-28/04-29", "06-16/06-17*", "07-28/07-29", "09-15/09-16*",
                        "10-27/10-28", "12-08/12-09*"],
                 2027: ["01-26/01-27", "03-16/03-17", "04-27/04-28", "06-08/06-09", "07-27/07-28", "09-14/09-15",
                        "10-26/10-27", "11-16/11-17"]}
_BUILTIN_CBC = {2026: ["03-19", "06-18", "09-17", "12-17"]}
CBC_SOURCE_2026 = "https://www.cbc.gov.tw/tw/cp-302-189514-82841-1.html"


# ---------- 事件 ----------
def _us_dst(day: date) -> bool:
    """美國的日光節約時間（2007 年起）：三月第二個星期日到十一月第一個星期日。只看日期：14:00 不會碰到凌晨 2 點的切換。"""
    march = date(day.year, 3, 8 + (6 - date(day.year, 3, 8).weekday()) % 7)
    november = date(day.year, 11, 1 + (6 - date(day.year, 11, 1).weekday()) % 7)
    return march <= day < november


def fomc_event(start: date, end: date, sep: bool, source: str = FOMC_URL) -> dict:
    zone = timezone(timedelta(hours=-4 if _us_dst(end) else -5))
    decision = datetime(end.year, end.month, end.day, DECISION_HOUR, tzinfo=zone)
    return {"id": f"fomc-{end.isoformat()}", "kind": "fomc", "start": start.isoformat(), "end": end.isoformat(),
            "decision_at": decision.isoformat(), "sep": sep, "source": source}


def cbc_event(day: date, source: str) -> dict:
    return {"id": f"cbc-{day.isoformat()}", "kind": "cbc", "start": day.isoformat(), "end": day.isoformat(),
            "decision_at": None, "sep": False, "source": source}


def _builtin() -> list[dict]:
    out = []
    for year, rows in _BUILTIN_FOMC.items():
        for row in rows:
            a, b = row.rstrip("*").split("/")
            out.append(fomc_event(date.fromisoformat(f"{year}-{a}"), date.fromisoformat(f"{year}-{b}"), row.endswith("*")))
    for year, rows in _BUILTIN_CBC.items():
        out.extend(cbc_event(date.fromisoformat(f"{year}-{d}"), CBC_SOURCE_2026) for d in rows)
    return out


# ---------- 解析 ----------
def _text(html: str) -> str:
    return re.sub(r"\s+", " ", unescape(_TAG.sub(" ", html)))


def parse_fomc(html: str) -> list[dict]:
    """FOMC 日程頁：每個「YYYY FOMC Meetings」區塊裡的月份和日期（1-2 或 31-1，跨月的月份寫成 Jan/Feb）。
    日期後面有 * 是有經濟預測的那次；寫成別的（臨時會議的說明、notation vote）的不收。"""
    heads = [(m.start(), int(m.group(1))) for m in _FOMC_YEAR.finditer(html)]
    out: list[dict] = []
    for i, (pos, year) in enumerate(heads):
        chunk = html[pos:heads[i + 1][0] if i + 1 < len(heads) else len(html)]
        for month_text, day_text in _FOMC_MEETING.findall(chunk):
            months = [_MONTHS.get(m.strip().lower()[:3]) for m in month_text.split("/")]
            days = _DAYS.fullmatch(day_text.replace("*", "").strip())
            if None in months or not days:
                continue
            d1, d2 = int(days.group(1)), int(days.group(2) or days.group(1))
            m1, m2 = months[0], months[-1]
            if len(months) == 1 and d2 < d1:
                continue
            try:
                start = date(year, m1, d1)
                end = date(year + (1 if m2 < m1 else 0), m2, d2)
            except ValueError:
                continue
            if 0 <= (end - start).days <= 3:
                out.append(fomc_event(start, end, "*" in day_text))
            if len(out) >= MAX_PER_PAGE:
                return out
    return out


def parse_cbc(html: str, source: str) -> list[dict]:
    """「…年中央銀行理監事聯席會議預定日期」新聞稿：標題之後同一個民國年的「Y年M月D日」。標題前面的發布日期不算。"""
    text = _text(html)
    for head in _CBC_TITLE.finditer(text):  # 網頁的 <title> 和選單也有這個標題：用第一個後面接得到日期的
        roc = head.group(1)
        out = []
        for m, d in re.findall(rf"{roc}\s*年\s*(\d{{1,2}})\s*月\s*(\d{{1,2}})\s*日", text[head.end():head.end() + 600]):  # i18n-ok
            try:
                out.append(cbc_event(date(int(roc) + 1911, int(m), int(d)), source))
            except ValueError:
                continue
        if out:
            return out[:MAX_PER_PAGE]
    return []


def cbc_releases(html: str) -> list[str]:
    """央行新聞稿列表裡，標題是「…年中央銀行理監事聯席會議預定日期」的那幾篇的網址（只收央行自己的 cp-302 網址）。"""
    found = [CBC_HOST + href for href, label in _CBC_LINK.findall(html) if _CBC_TITLE.search(_text(label))]
    return list(dict.fromkeys(found))[:MAX_RELEASES]


# ---------- 存檔 ----------
def _path(app) -> Path:
    """app（有 lib 的）或書庫根目錄（分類時只有 lib）。"""
    root = app if isinstance(app, (str, Path)) else app.lib.root
    return Path(root) / CALENDAR_FILE


def _valid(ev) -> bool:
    if not isinstance(ev, dict) or ev.get("kind") not in KINDS or not isinstance(ev.get("id"), str):
        return False
    try:
        start, end = date.fromisoformat(ev["start"]), date.fromisoformat(ev["end"])
        if ev.get("decision_at") is not None:
            datetime.fromisoformat(ev["decision_at"])
    except (KeyError, TypeError, ValueError):
        return False
    return start <= end and isinstance(ev.get("source"), str) and ev["source"].startswith("https://")


def load(app) -> dict:
    """讀存檔。壞掉的檔（JSON 解析不了、讀不到）當成沒有存過：月曆照樣用內建的，下一次抓到就整個重寫。"""
    try:
        data = read_json(_path(app), {})
    except (OSError, ValueError) as e:
        log.warning("calendar store unreadable: %s", type(e).__name__)
        data = {}
    data = data if isinstance(data, dict) else {}
    events = [e for e in data.get("events") or [] if _valid(e)][:MAX_EVENTS] if isinstance(data.get("events"), list) else []
    checked = data.get("checked") if isinstance(data.get("checked"), dict) else {}
    return {"events": events, "checked": {k: v for k, v in checked.items() if k in KINDS and isinstance(v, str)}}


def events(app) -> list[dict]:
    """存檔的事件，加上存檔裡沒有的年份的內建事件（同一個來源、同一年，抓到的蓋過內建的）。依開始日期排。"""
    stored = load(app)["events"]
    have = {(e["kind"], e["end"][:4]) for e in stored}
    merged = stored + [e for e in _builtin() if (e["kind"], e["end"][:4]) not in have]
    return sorted(merged, key=lambda e: (e["start"], e["kind"]))


def _merge(old: list[dict], kind: str, new: list[dict]) -> list[dict]:
    """新抓到的蓋過舊的同一個來源、同一年的事件；別的年份的舊事件留著（Fed 的頁面只列近幾年，央行一篇只有一年）。"""
    years = {e["end"][:4] for e in new}
    kept = [e for e in old if not (e["kind"] == kind and e["end"][:4] in years)]
    return sorted(kept + new, key=lambda e: e["start"])[-MAX_EVENTS:]


def _get(url: str, opts: dict) -> str:
    got = fetch.fetch(url, source=SOURCE, accept=("text/html", "application/xhtml"), **opts)
    return got.text()


def _fetch_fomc(opts: dict) -> list[dict]:
    return parse_fomc(_get(FOMC_URL, opts))


def _fetch_cbc(opts: dict) -> list[dict]:
    found: list[dict] = []
    for page in CBC_LISTS:
        for url in cbc_releases(_get(page, opts)):
            found.extend(parse_cbc(_get(url, opts), url))
        if found:
            break
    return found


class NotRefreshed(RuntimeError):
    """有來源因為暫時的原因（網路、逾時、上游、存不了、程式要關）沒抓成：讓排程器過 RETRY_AFTER 再試，不等一整天。"""


RETRY_KINDS = frozenset({"timeout", "network", "upstream", "over_limit", "save_failed", "stopped"})


def run(app) -> dict:
    """排程器用的入口：refresh，有暫時性的失敗就丟 NotRefreshed（排程器不記成成功）。"""
    result = refresh(app)
    if RETRY_KINDS & set(result.values()):
        raise NotRefreshed(",".join(sorted(RETRY_KINDS & set(result.values()))))
    return result


def refresh(app, now: datetime | None = None) -> dict:
    """兩個來源各抓一次。成功（解析出至少一個事件）就存起來並記下檢查時間；失敗只記錯誤類別，保留原本的。
    回傳每個來源的結果（ok 或錯誤類別），給 log 和測試看。央行列表裡沒有「預定日期」新聞稿是常態（一年只有 12 月一篇），
    算檢查過、沒有新的。抓失敗不在這裡重試（LIMITS），交給排程器過 RETRY_AFTER 再跑（run）：啟動時沒網路也不會卡住別的工作。
    程式要關時（app.scheduler.stopping）不開始下一個來源（結果是 stopped）。"""
    now = now or datetime.now(timezone.utc)
    opts = dict(getattr(app, "fetch_options", None) or {})
    opts.setdefault("limits", LIMITS)
    stopping = getattr(getattr(app, "scheduler", None), "stopping", None)
    result: dict[str, str] = {}
    fresh: dict[str, list[dict]] = {}
    for kind, get in (("fomc", _fetch_fomc), ("cbc", _fetch_cbc)):
        if stopping is not None and stopping.is_set():
            result[kind] = "stopped"
            continue
        try:
            got = get(opts)
        except fetch.FetchError as e:
            log.warning("calendar %s %s", kind, e.log_line())
            result[kind] = e.kind
            continue
        except Exception as e:  # noqa: BLE001 解析壞掉的頁面：只記類型，保留原本的
            log.warning("calendar %s parse failed: %s", kind, type(e).__name__)
            result[kind] = "internal"
            continue
        if kind == "fomc" and not got:
            result[kind] = "no_events"  # Fed 的頁面改版了：保留原本的，不記成檢查過
            continue
        fresh[kind] = got
        result[kind] = "ok"
    if not fresh:
        return result
    root = Path(app.lib.root)
    try:
        root.mkdir(parents=True, exist_ok=True)
        with dir_lock(root, ".calendar-events.lock"):
            data = load(app)
            for kind, got in fresh.items():
                data["events"] = _merge(data["events"], kind, got) if got else data["events"]
                data["checked"][kind] = now.isoformat()
            write_json_atomic(_path(app), data)
    except (OSError, TimeoutError) as e:
        log.warning("calendar not saved: %s", type(e).__name__)
        return {k: ("save_failed" if v == "ok" else v) for k, v in result.items()}
    return result


# ---------- API ----------
PREFIX = "/api/calendar"
NEWS_PATH = PREFIX + "/news"
UNRELATED_PATH = PREFIX + "/unrelated"


def handles(path: str) -> bool:
    return path in (PREFIX, NEWS_PATH)


class QueryError(ValueError):
    pass


def _grid(month: str) -> tuple[date, date]:
    """month（YYYY-MM）畫成月曆時看得到的第一天和最後一天：前面補到週日、後面補到週六。"""
    m = _MONTH_PARAM.fullmatch(month or "")
    if not m or not 1 <= int(m.group(2)) <= 12 or not 1900 <= int(m.group(1)) <= 2999:
        raise QueryError("month")
    first = date(int(m.group(1)), int(m.group(2)), 1)
    last = (first.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1)
    return first - timedelta(days=(first.weekday() + 1) % 7), last + timedelta(days=(5 - last.weekday()) % 7)


def news_counts(app, start: date, end: date) -> dict[str, int]:
    """每天幾則新聞：AI 分類記下的 item_days（發布日期；時間不明的用匯入日期；台北時間）。
    只算這個書庫裡還在的（丟進垃圾桶的、別的書庫位置匯入的，item_days 都還留著紀錄）；最多看 MAX_COUNT_ROWS 筆。
    資料庫還沒建或讀不出來回空的。"""
    path = Path(getattr(app, "ledger_path", None) or ledger.default_path())
    if not path.exists():
        return {}
    db = None
    try:
        db = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True, timeout=COUNT_TIMEOUT)
        rows = db.execute("SELECT item_id, day FROM item_days WHERE day BETWEEN ? AND ? ORDER BY day LIMIT ?",
                          (start.isoformat(), end.isoformat(), MAX_COUNT_ROWS + 1)).fetchall()
    except sqlite3.Error as e:
        log.warning("calendar news counts failed %s", type(e).__name__)
        return {}
    finally:
        if db is not None:
            db.close()
    if len(rows) > MAX_COUNT_ROWS:
        log.warning("calendar news counts truncated at %d", MAX_COUNT_ROWS)
        rows = rows[:MAX_COUNT_ROWS]
    counts: dict[str, int] = {}
    for item_id, day in rows:
        if isinstance(item_id, str) and isinstance(day, str) and app.lib.ws(item_id) is not None:
            counts[day] = counts.get(day, 0) + 1
    return counts


def decision_day(e: dict) -> str:
    """決議公布那天（台北日期）：Fed 美東下午公布，台灣已經是隔天凌晨；央行沒有決議時刻，用開會那天。"""
    return datetime.fromisoformat(e["decision_at"]).astimezone(TAIPEI).date().isoformat() if e["decision_at"] else e["end"]


# ---------- AI 分類的候選會議（ticket 187） ----------
WINDOW_DAYS = 35                      # 新聞時間前後幾天內的會議算候選（央行一季開一次，會前一個多月就有新聞在講）
MAX_CANDIDATES = 6                    # 最多給 AI 幾個候選
# AI 掛新聞的開關。ticket 187 的小樣本沒過門檻先關著；ticket 190 放寬範圍、補規則後新樣本過了（2026-12-05）才打開。
# 改候選範圍或會議規則之後，要再跑一次小樣本。False：分類不送候選，月曆不顯示相關新聞。
LINK_NEWS = True
EVENT_ID = re.compile(r"(fomc|cbc)-[0-9]{4}-[0-9]{2}-[0-9]{2}")


def candidates(where, at: datetime) -> list[dict]:
    """這則新聞（時間 at）的候選會議：決議那天（台北）在前後 WINDOW_DAYS 天內的，依距離（同距離先 Fed）最多 MAX_CANDIDATES 個。
    where 是 app 或書庫根目錄。"""
    day = at.astimezone(TAIPEI).date()
    near = []
    for e in events(where):
        gap = abs((date.fromisoformat(decision_day(e)) - day).days)
        if gap <= WINDOW_DAYS:
            near.append((gap, e["kind"] != "fomc", e["start"], e))
    return [e for *_, e in sorted(near, key=lambda x: x[:3])][:MAX_CANDIDATES]


def prompt_lines(cands: list[dict]) -> tuple[list[str], dict[str, str]]:
    """給 AI 的會議清單（每行一個，代號 v1…）和代號對應的事件 id。"""
    lines, refs = [], {}
    for i, e in enumerate(cands, 1):
        ref = f"v{i}"
        refs[ref] = e["id"]
        if e["kind"] == "fomc":
            at = datetime.fromisoformat(e["decision_at"]).astimezone(TAIPEI)
            text = (f"Fed 利率會議（FOMC），{e['start']}～{e['end']} 開會（美東），"  # i18n-ok 給 AI 的 prompt
                    f"決議公布：台北 {at:%Y-%m-%d %H:%M}")  # i18n-ok
        else:
            text = f"台灣央行理監事聯席會議，{e['start']} 下午開會，會後公布決議"  # i18n-ok 給 AI 的 prompt
        lines.append(f"{ref}｜{text}")  # i18n-ok 給 AI 的 prompt
    return lines, refs


# ---------- 相關新聞和「不相關」（ticket 187） ----------
MAX_NEWS = 50                         # 一場會議最多列幾則
MAX_SCAN = 500                        # 最多看幾則掛到這場會議的分類結果（含已刪、標了不相關的）
MAX_UNRELATED = 50                    # 一則最多記幾場「不相關」的會議
MAX_BODY = 1024                       # POST 本文上限（bytes）


def _linked(app, event_id: str) -> list[tuple[str, str | None]]:
    """最新一次分類掛到這場會議的資料 [(id, AI 給的主題)]，新分類的在前。讀不出來回空的。"""
    path = Path(getattr(app, "ledger_path", None) or ledger.default_path())
    if not path.exists():
        return []
    db = None
    try:
        db = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True, timeout=COUNT_TIMEOUT)
        rows = db.execute("SELECT item_id, json_extract(body, '$.topic') FROM triage_results "
                          "WHERE seq IN (SELECT MAX(seq) FROM triage_results GROUP BY item_id) "
                          "AND json_extract(body, '$.event') = ? ORDER BY seq DESC LIMIT ?", (event_id, MAX_SCAN)).fetchall()
    except sqlite3.Error as e:
        log.warning("calendar related news failed %s", type(e).__name__)
        return []
    finally:
        if db is not None:
            db.close()
    return [(i, t if isinstance(t, str) else None) for i, t in rows if isinstance(i, str)]


def _news_row(ws, topic_ai: str | None) -> dict | None:
    from . import triage  # triage 也 import 這裡：用到才載入
    paper = ws.load("paper") or {}
    meta = paper.get("meta") or {}
    item = ws.load("item") or {}
    found = triage.item_time(meta, item)
    if found is None:
        return None
    ov = item.get("meta_override") or {}
    title = lambda k: ov.get(k) or meta.get(k) or ""  # noqa: E731
    return {"id": ws.id, "title_zh": title("title_zh"), "title_en": title("title_en"), "target": meta.get("target", ""),
            "publisher": ov.get("publisher") or meta.get("publisher", ""), "at": ledger.iso(found[0]), "time_known": found[1],
            "topic": item.get("topic") if item.get("topic") in triage.TOPICS else (topic_ai if topic_ai in triage.TOPICS else ""),
            "reader_url": f"/read/{ws.id}"}


def api_news(app, query: dict) -> dict:
    """GET /api/calendar/news?event=<id>：AI 分類掛到這場會議、還在書庫裡、使用者沒標「不相關」的新聞，依時間新的在前，最多 MAX_NEWS 則。"""
    event_id = query.get("event") or ""
    if not EVENT_ID.fullmatch(event_id):
        raise QueryError("event")
    rows = []
    for item_id, topic_ai in _linked(app, event_id):
        ws = app.lib.ws(item_id)
        if ws is None:
            continue
        try:
            if event_id in ((ws.load("item") or {}).get("event_unrelated") or []):
                continue
            row = _news_row(ws, topic_ai)
        except (OSError, ValueError) as e:  # 一則讀不出來就跳過，log 只記 ID 和錯誤類型
            log.warning("calendar related news skipped %s %s", item_id, type(e).__name__)
            continue
        if row:
            rows.append(row)
    rows.sort(key=lambda r: r["at"], reverse=True)
    return {"event": event_id, "enabled": LINK_NEWS, "items": rows[:MAX_NEWS], "total": len(rows)}


def api_unrelated(app, data) -> dict:
    """POST /api/calendar/unrelated {item, event}：使用者說這則跟這場會議無關。記在那則的 item.json，之後不再列在這場會議下。"""
    if not isinstance(data, dict):
        raise EntityError(tr("資料格式不對。"), "body")
    item_id, event_id = data.get("item"), data.get("event")
    if not isinstance(event_id, str) or not EVENT_ID.fullmatch(event_id):
        raise EntityError(tr("沒有這場會議。"), "event")
    ws = app.lib.ws(item_id) if isinstance(item_id, str) else None
    if ws is None:
        raise EntityError(tr("找不到這則資料。"), "item")

    def add(item):
        marks = [m for m in item.get("event_unrelated") or [] if isinstance(m, str) and m != event_id]
        item["event_unrelated"] = (marks + [event_id])[-MAX_UNRELATED:]
        return item["event_unrelated"]
    return {"item": ws.id, "event": event_id, "event_unrelated": ws.update("item", add)}


def api_get(app, query: dict, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    today = now.astimezone(TAIPEI).date()
    start, end = _grid(query.get("month") or today.strftime("%Y-%m"))
    shown = []
    for e in events(app):
        # 月曆把 Fed 的決議標在台灣的那一天
        day = decision_day(e)
        if min(e["start"], day) <= end.isoformat() and max(e["end"], day) >= start.isoformat():
            shown.append({**e, "decision_day": day})
    return {"month": query.get("month") or today.strftime("%Y-%m"), "start": start.isoformat(), "end": end.isoformat(),
            "today": today.isoformat(), "events": shown, "news": news_counts(app, start, end), "checked": load(app)["checked"]}
