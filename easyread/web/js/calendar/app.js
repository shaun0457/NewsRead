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
  const S = { month: "", data: null, picked: "", kinds: { fomc: true, cbc: true }, seq: 0 };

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
      '<div class="when">' + when + "</div>" + '<div class="tags">' + tags + "</div>" + sourceHtml(D, e);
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

  function render() {
    const D = S.data;
    const [y, m] = ymd(S.month);
    $("#calTitle").textContent = T().title(y, m);
    document.title = T().title(y, m) + " · NewsRead";
    if (!D) return;
    $("#calGrid").innerHTML = gridHtml(D);
    $("#calSide").innerHTML = sideHtml(D);
    $("#calNote").textContent = T().note;
  }

  async function load(month) {
    const my = ++S.seq;
    S.month = month;
    S.data = null;
    render();
    $("#calStatus").textContent = T().loading;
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
