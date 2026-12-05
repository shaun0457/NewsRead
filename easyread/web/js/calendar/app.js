/* 大事月曆（ticket 186）：Fed 利率會議、台灣央行理監事會，和每天發布了幾則新聞。畫面照 2026-12-05 核准的 mockup。
   資料走 GET /api/calendar?month=YYYY-MM：伺服器給這個月畫成月曆時看得到的日子（start～end，週日到週六）、事件、
   每天的新聞則數、今天（台北日期）和兩個來源上次檢查的時間。
   日期都是「月曆上的日子」（YYYY-MM-DD 字串），不轉成 Date（new Date("2026-12-08") 在美洲會變成前一天）；
   日子的加減用 Date.UTC 當成不帶時區的曆法計算。決議時刻是真正的時間點，用 Intl 指定 IANA 時區（美東、台北）顯示。 */
window.PR = window.PR || {};
(function (PR) {
  "use strict";

  const TIMEOUT_MS = 20000;
  const DAY_MS = 86400000;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => PR.esc(String(s == null ? "" : s));
  // news：每場會議的相關新聞（ticket 187）{事件 id: {state: loading | ok | error, items, total, error}}；換月份時清掉，重讀才看得到新掛上的
  const S = { month: "", data: null, picked: "", kinds: { fomc: true, cbc: true }, seq: 0, news: {} };

  /* ---------- 日子（YYYY-MM-DD）的曆法計算 ---------- */
  const ymd = (s) => s.split("-").map(Number);
  const dayNum = (s) => { const [y, m, d] = ymd(s); return Date.UTC(y, m - 1, d) / DAY_MS; };
  const fromNum = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);
  const monthOf = (s) => s.slice(0, 7);
  const shiftMonth = (month, step) => {
    const [y, m] = ymd(month);
    const t = y * 12 + (m - 1) + step;
    return Math.floor(t / 12) + "-" + String((t % 12) + 1).padStart(2, "0");
  };
  PR.calendarDays = { dayNum, fromNum, shiftMonth };  // 給測試

  const loc = () => (PR.lang === "en" ? "en" : "zh-TW");
  const fmtTime = (iso, zone) => new Intl.DateTimeFormat(loc(), { timeZone: zone, month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  const fmtClock = (iso, zone) => new Intl.DateTimeFormat(loc(), { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  const fmtDay = (s) => { const [, m, d] = ymd(s); return PR.t("{m}/{d}", { m, d }); };
  const monthName = (m) => new Intl.DateTimeFormat(loc(), { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2000, m - 1, 1)));
  const fmtChecked = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleString(loc(), { dateStyle: "short", timeStyle: "short" }); };

  const T = () => ({
    title: (y, m) => new Intl.DateTimeFormat(loc(), { year: "numeric", month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 1))),
    weekdays: [PR.t("日"), PR.t("一"), PR.t("二"), PR.t("三"), PR.t("四"), PR.t("五"), PR.t("六")],
    news: (n) => PR.t("{n} 則", { n }),
    newsTitle: (n) => PR.t("那天發布了 {n} 則新聞", { n }),
    fomcDay: (i) => PR.t("Fed 會議第 {i} 天", { i }),
    fomcDecision: PR.t("Fed 利率決議"),
    cbc: PR.t("台灣央行理監事會"),
    fomcKind: PR.t("Fed 利率會議（FOMC）"),
    cbcKind: PR.t("台灣央行理監事聯席會議"),
    fomcName: (m) => PR.t("{month}利率決議", { month: monthName(m) }),
    cbcName: (m) => PR.t("{month}理監事會", { month: monthName(m) }),
    fomcWhen: (a, b) => PR.t("會議 {a}–{b}（美東）", { a, b }),
    decisionEt: (time) => PR.t("決議公布：美東 {time}", { time }),
    decisionTw: (time) => PR.t("＝ 台灣 {time}", { time }),
    cbcWhen: (d) => PR.t("{d} 下午開會，會後記者會公布決議", { d }),
    sep: PR.t("附經濟預測（SEP）"),
    left: (n) => (n === 0 ? PR.t("就是今天") : n > 0 ? PR.t("還有 {n} 天", { n }) : PR.t("{n} 天前", { n: -n })),
    source: PR.t("日期來源"),
    fomcSource: PR.t("Fed 官網 FOMC 日程"),
    cbcSource: PR.t("中央銀行新聞稿"),
    checked: (t) => PR.t("{time} 檢查過", { time: t }),
    notChecked: PR.t("還沒連上官網檢查過，先用內建的日期"),
    noEvents: PR.t("這個月沒有 Fed 或台灣央行的會議。"),
    pickOne: PR.t("點月曆上的會議看詳情。"),
    note: PR.t("每天右上角是那天發布的新聞則數（台灣時間；發布時間不明的算匯入那天）。會議日期每天自動和官網對一次。"),
    loadFailed: PR.t("載入不了月曆："),
    retry: PR.t("重試"),
    related: PR.t("相關新聞"),
    byAi: PR.t("AI 判斷"),
    newsLoading: PR.t("讀取相關新聞…"),
    newsFailed: PR.t("讀不到相關新聞："),
    newsEmpty: PR.t("還沒有新聞掛在這場會議下。新聞匯入後，AI 分類時會判斷它是不是在講這場會議（只看有發布時間的新聞）。"),
    unrelated: PR.t("不相關"),
    unrelatedLabel: (title) => PR.t("「{title}」和這場會議不相關，拿掉", { title }),
    unrelatedFailed: PR.t("沒拿掉："),
    removed: (title) => PR.t("已拿掉「{title}」", { title }),
    topics: { markets: PR.t("市場行情"), company: PR.t("公司與財報"), industry: PR.t("產業與科技"), policy: PR.t("政策與政治"),
      macro: PR.t("總經與利率"), deals: PR.t("併購與資金"), personal: PR.t("理財與生活"), other: PR.t("其他") },
    loading: PR.t("載入中…"),
  });

  /* ---------- 事件放到哪幾天 ---------- */
  function pillsByDay(events) {
    const t = T();
    const out = {};
    const add = (day, pill) => { (out[day] = out[day] || []).push(pill); };
    for (const e of events) {
      if (!S.kinds[e.kind]) continue;
      if (e.kind === "fomc") {
        for (let n = dayNum(e.start), i = 1; n <= dayNum(e.end); n++, i++) add(fromNum(n), { id: e.id, kind: "fomc", label: t.fomcDay(i) });
        add(e.decision_day, { id: e.id, kind: "fomc decision", label: fmtClock(e.decision_at, "Asia/Taipei") + " " + t.fomcDecision });
      } else {
        add(e.start, { id: e.id, kind: "cbc", label: t.cbc });
      }
    }
    return out;
  }

  function gridHtml(D) {
    const t = T();
    const pills = pillsByDay(D.events);
    const rows = [];
    let cells = [];
    for (let n = dayNum(D.start); n <= dayNum(D.end); n++) {
      const day = fromNum(n);
      const inMonth = monthOf(day) === S.month;
      const count = inMonth ? (D.news[day] || 0) : 0;
      const evs = (inMonth ? pills[day] || [] : []).map((p) =>
        '<button type="button" class="cal-ev ' + p.kind + '" data-ev="' + esc(p.id) + '" aria-pressed="' + (p.id === S.picked) + '">' + esc(p.label) + "</button>").join("");
      cells.push("<td" + (inMonth ? "" : ' class="out"') + (day === D.today ? ' aria-current="date"' : "") + ">" +
        '<div class="cal-day"><span class="n">' + ymd(day)[2] + "</span>" +
        (count ? '<span class="news" title="' + esc(t.newsTitle(count)) + '">' + esc(t.news(count)) + "</span>" : "") + "</div>" + evs + "</td>");
      if (cells.length === 7) { rows.push("<tr>" + cells.join("") + "</tr>"); cells = []; }
    }
    const [y, m] = ymd(S.month);
    return '<div class="cal-scroll"><table class="cal"><caption class="sr-only">' + esc(t.title(y, m)) + "</caption><thead><tr>" +
      t.weekdays.map((w) => '<th scope="col">' + esc(w) + "</th>").join("") + "</tr></thead><tbody>" + rows.join("") + "</tbody></table></div>";
  }

  function sideHtml(D) {
    const t = T();
    const shown = D.events.filter((e) => S.kinds[e.kind] && (monthOf(e.start) === S.month || monthOf(e.decision_day) === S.month));
    const e = shown.find((x) => x.id === S.picked);
    if (!e) return '<p class="empty">' + esc(shown.length ? t.pickOne : t.noEvents) + "</p>" + sourceHtml(D);
    const anchor = e.kind === "fomc" ? e.decision_day : e.start;
    const left = dayNum(anchor) - dayNum(D.today);
    const m = ymd(e.end)[1];
    const kind = '<div class="kind ' + e.kind + '"><span class="swatch ' + e.kind + '" aria-hidden="true"></span>' + esc(e.kind === "fomc" ? t.fomcKind : t.cbcKind) + "</div>";
    const when = e.kind === "fomc"
      ? esc(t.fomcWhen(fmtDay(e.start), fmtDay(e.end))) + "<br>" + esc(t.decisionEt(fmtTime(e.decision_at, "America/New_York"))) +
        "<br><b>" + esc(t.decisionTw(fmtTime(e.decision_at, "Asia/Taipei"))) + "</b>"
      : esc(t.cbcWhen(fmtDay(e.start)));
    const tags = (e.sep ? '<span class="chip">' + esc(t.sep) + "</span>" : "") + '<span class="chip">' + esc(t.left(left)) + "</span>";
    return kind + "<h2>" + esc(e.kind === "fomc" ? t.fomcName(m) : t.cbcName(m)) + "</h2>" +
      '<div class="when">' + when + "</div>" + '<div class="tags">' + tags + "</div>" + newsHtml(e) + sourceHtml(D, e);
  }

  /* ---------- 相關新聞（ticket 187） ---------- */
  const READER = /^\/read\/[A-Za-z0-9_-]{4,64}$/;
  const fmtNewsTime = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleString(loc(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); };
  const newsTitle = (i) => (PR.titles ? PR.titles(i).main : i.title_zh || i.title_en || "");

  function newsRow(i) {
    const t = T();
    const title = newsTitle(i);
    const meta = [i.publisher, fmtNewsTime(i.at), t.topics[i.topic] || ""].filter(Boolean).join(" · ");
    const link = READER.test(i.reader_url || "") ? '<a href="' + esc(i.reader_url) + '">' + esc(title) + "</a>" : esc(title);
    return '<li><div class="cal-news-text">' + link + '<div class="meta">' + esc(meta) + "</div></div>" +
      '<button type="button" class="btn line cal-unrelated" data-unrelated="' + esc(i.id) + '" aria-label="' + esc(t.unrelatedLabel(title)) + '">' +
      esc(t.unrelated) + "</button></li>";
  }

  function newsHtml(e) {
    const t = T();
    const N = S.news[e.id];
    if (N && N.state === "ok" && !N.enabled) return "";  // AI 掛新聞還沒開（ticket 187 小樣本沒過門檻）
    const count = N && N.state === "ok" ? '<span class="count">' + esc(t.news(N.total)) + "</span>" : "";
    let body;
    if (!N || N.state === "loading") body = '<p class="note">' + esc(t.newsLoading) + "</p>";
    else if (N.state === "error") body = '<p class="note">' + esc(t.newsFailed) + esc(N.error) + ' <button class="btn line" type="button" data-news-retry>' + esc(t.retry) + "</button></p>";
    else if (!N.items.length) body = '<p class="note">' + esc(t.newsEmpty) + "</p>";
    else body = '<ul class="cal-news-list" role="list">' + N.items.map(newsRow).join("") + "</ul>";
    return '<section class="cal-news" aria-labelledby="calNewsTitle"><div class="cal-news-head"><h3 id="calNewsTitle" tabindex="-1">' + esc(t.related) +
      '</h3><span class="chip">' + esc(t.byAi) + '</span><span class="spacer"></span>' + count + "</div>" + body + "</section>";
  }

  /* 選到的會議的相關新聞：每場只讀一次（讀失敗可以重試），讀回來時還選著它才重畫側欄 */
  async function ensureNews(id) {
    if (!id || S.news[id]) return;
    S.news[id] = { state: "loading" };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const d = await PR.api("/api/calendar/news?event=" + encodeURIComponent(id), { signal: ctrl.signal });
      const items = Array.isArray(d && d.items) ? d.items : [];
      S.news[id] = { state: "ok", enabled: !(d && d.enabled === false), items, total: Math.max(Number(d && d.total) || 0, items.length) };
    } catch (e) {
      S.news[id] = { state: "error", error: (e && e.message) || "" };
    } finally {
      clearTimeout(timer);
    }
    if (S.picked === id && S.data) renderSide();
  }

  /* 「不相關」：伺服器記下之後才從清單拿掉；焦點移到下一則的「不相關」（沒有就上一則、再沒有就標題） */
  async function markUnrelated(btn) {
    const event = S.picked;
    const N = S.news[event];
    const id = btn.dataset.unrelated;
    if (!N || N.state !== "ok" || btn.disabled) return;
    btn.disabled = true;
    try {
      await PR.api("/api/calendar/unrelated", { method: "POST", body: { item: id, event } });
    } catch (e) {
      btn.disabled = false;
      if (PR.toast) PR.toast(T().unrelatedFailed + ((e && e.message) || ""));
      return;
    }
    const at = N.items.findIndex((x) => x.id === id);
    if (at < 0) return;
    const [gone] = N.items.splice(at, 1);
    N.total = Math.max(0, N.total - 1);
    if (S.picked !== event) return;
    renderSide();
    const rest = document.querySelectorAll("[data-unrelated]");
    const next = rest[Math.min(at, rest.length - 1)] || $("#calNewsTitle");
    if (next) next.focus();
    $("#calStatus").textContent = T().removed(newsTitle(gone));
  }

  function sourceHtml(D, e) {
    const t = T();
    const line = (kind, name, href) => {
      const at = D.checked && D.checked[kind];
      const link = /^https:\/\//.test(href || "") ? '<a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + esc(name) + "</a>" : esc(name);
      return link + esc(PR.t("：")) + esc(at ? t.checked(fmtChecked(at)) : t.notChecked);
    };
    const rows = e ? [line(e.kind, e.kind === "fomc" ? t.fomcSource : t.cbcSource, e.source)]
      : [line("fomc", t.fomcSource, "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"), line("cbc", t.cbcSource, "")];
    return '<div class="src">' + esc(t.source) + "<br>" + rows.join("<br>") + "</div>";
  }

  /* 預設選這個月第一個還沒過的會議；都過了就選最後一個 */
  function defaultPick(D) {
    const mine = D.events.filter((e) => S.kinds[e.kind] && monthOf(e.decision_day) === S.month);
    const next = mine.find((e) => dayNum(e.decision_day) >= dayNum(D.today));
    return (next || mine[mine.length - 1] || {}).id || "";
  }

  function renderSide() {
    $("#calSide").innerHTML = sideHtml(S.data);
    ensureNews(S.picked);
  }

  function render() {
    const D = S.data;
    const [y, m] = ymd(S.month);
    $("#calTitle").textContent = T().title(y, m);
    document.title = T().title(y, m) + " · NewsRead";
    if (!D) return;
    $("#calGrid").innerHTML = gridHtml(D);
    $("#calNote").textContent = T().note;
    renderSide();
  }

  async function load(month) {
    const my = ++S.seq;
    S.month = month;
    S.data = null;
    S.news = {};
    render();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const D = await PR.api("/api/calendar?month=" + encodeURIComponent(month), { signal: ctrl.signal });
      if (my !== S.seq) return;
      S.data = D;
      S.picked = defaultPick(D);
      render();
      $("#calStatus").textContent = T().title(...ymd(month));
    } catch (e) {
      if (my !== S.seq) return;
      $("#calGrid").innerHTML = '<div class="card cal-error"><p>' + esc(T().loadFailed) + esc((e && e.message) || "") + '</p><button class="btn line" type="button" data-retry>' + esc(T().retry) + "</button></div>";
      $("#calSide").innerHTML = "";
      $("#calStatus").textContent = T().loadFailed;
    } finally {
      clearTimeout(timer);
    }
    const url = new URL(location.href);
    url.searchParams.set("month", month);
    history.replaceState(null, "", url);
  }

  function onClick(ev) {
    const step = ev.target.closest("[data-step]");
    if (step) {
      const n = Number(step.dataset.step);
      return load(n === 0 ? (S.data ? monthOf(S.data.today) : localMonth()) : shiftMonth(S.month, n));
    }
    if (ev.target.closest("[data-retry]")) return load(S.month);
    if (ev.target.closest("[data-news-retry]")) {
      delete S.news[S.picked];
      return renderSide();
    }
    const off = ev.target.closest("[data-unrelated]");
    if (off) return markUnrelated(off);
    const pill = ev.target.closest("[data-ev]");
    if (pill) {
      S.picked = pill.dataset.ev;
      render();
      const again = document.querySelector('[data-ev="' + CSS.escape(S.picked) + '"]');
      if (again) again.focus();
    }
  }

  function onChange(ev) {
    const box = ev.target.closest("input[data-kind]");
    if (!box) return;
    S.kinds[box.dataset.kind] = box.checked;
    if (S.data && !S.data.events.some((e) => e.id === S.picked && S.kinds[e.kind])) S.picked = defaultPick(S.data);
    render();
  }

  /* 還沒拿到伺服器的「今天」（台北日期）時，用這台電腦的月份 */
  function localMonth() {
    const now = new Date();
    return now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0");
  }

  function start() {
    document.addEventListener("click", onClick);
    document.addEventListener("change", onChange);
    const asked = new URL(location.href).searchParams.get("month") || "";
    load(/^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : localMonth());
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})(window.PR);
