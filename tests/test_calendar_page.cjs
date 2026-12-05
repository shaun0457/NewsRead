// 大事月曆（ticket 186）：日子的曆法計算、月曆格子、會議標籤放在哪天、側欄詳情、篩選、載入失敗
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const source = fs.readFileSync(path.join(__dirname, "../easyread/web/js/calendar/app.js"), "utf8");
const tick = () => new Promise((r) => setImmediate(r));

const DECEMBER = {
  month: "2026-12", start: "2026-11-29", end: "2027-01-02", today: "2026-12-05",
  events: [
    { id: "fomc-2026-12-09", kind: "fomc", start: "2026-12-08", end: "2026-12-09", decision_at: "2026-12-09T14:00:00-05:00",
      decision_day: "2026-12-10", sep: true, source: "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm" },
    { id: "cbc-2026-12-17", kind: "cbc", start: "2026-12-17", end: "2026-12-17", decision_at: null,
      decision_day: "2026-12-17", sep: false, source: "https://www.cbc.gov.tw/tw/cp-302-1-1.html" },
  ],
  news: { "2026-12-01": 3, "2026-11-30": 9 },
  checked: { fomc: "2026-12-05T02:00:00+00:00" },
};

const NEWS = {
  event: "fomc-2026-12-09", total: 2, items: [
    { id: "item0002", title_zh: "（範例）美債殖利率在 Fed 會議前走升", title_en: "", publisher: "範例財經", at: "2026-12-04T08:20:00Z",
      time_known: true, topic: "markets", reader_url: "/read/item0002" },
    { id: "item0001", title_zh: "（範例）Fed 會前：市場押注按兵不動", title_en: "", publisher: "Example Wire", at: "2026-12-03T02:00:00Z",
      time_known: true, topic: "macro", reader_url: "/read/item0001" },
  ],
};

// api：月曆本身；newsApi：相關新聞（預設每場都回 NEWS 的複本）；post：「不相關」
function setup({ href = "http://127.0.0.1/calendar?month=2026-12", api, newsApi, post, timers = { setTimeout, clearTimeout } } = {}) {
  const nodes = new Map();
  const node = (sel) => {
    if (!nodes.has(sel)) nodes.set(sel, { innerHTML: "", textContent: "" });
    return nodes.get(sel);
  };
  const listeners = {};
  const calls = [];
  const newsCalls = [];
  const posts = [];
  const focused = [];
  const toasts = [];
  const PR = {
    t: (s, values = {}) => s.replace(/\{(\w+)\}/g, (m, key) => values[key] ?? m),
    esc: (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    titles: (i) => ({ main: i.title_zh || i.title_en }),
    toast: (msg) => toasts.push(msg),
    api: async (url, opts = {}) => {
      if (opts.method === "POST") { posts.push({ url, body: opts.body }); return post ? post(url, opts) : { ok: true }; }
      if (url.startsWith("/api/calendar/news")) { newsCalls.push(url); return newsApi ? newsApi(url, opts) : structuredClone(NEWS); }
      calls.push(url);
      return api ? api(url, opts) : structuredClone(DECEMBER);
    },
  };
  const replaced = [];
  const context = {
    window: { PR },
    document: {
      readyState: "complete",
      title: "",
      querySelector: (sel) => (sel.startsWith("[data-ev=") ? { focus: () => focused.push(sel) } : sel === "#calNewsTitle" ? { focus: () => focused.push(sel) } : node(sel)),
      // 側欄現在的「不相關」按鈕（從 innerHTML 讀出來）
      querySelectorAll: (sel) => sel === "[data-unrelated]"
        ? [...node("#calSide").innerHTML.matchAll(/data-unrelated="([^"]+)"/g)].map((m) => ({ focus: () => focused.push("unrelated:" + m[1]) }))
        : [],
      addEventListener: (name, fn) => { listeners[name] = fn; },
    },
    location: { href },
    history: { replaceState: (a, b, url) => replaced.push(String(url)) },
    CSS: { escape: (s) => s },
    URL, AbortController, Intl, Date, ...timers,
  };
  vm.runInNewContext(source, context);
  const target = (attrs) => ({ closest: (sel) => {
    const key = sel.match(/data-(\w+)/)[1];
    return key in attrs ? { dataset: attrs, checked: attrs.checked } : null;
  } });
  return {
    PR, node, calls, newsCalls, posts, toasts, replaced, focused, context,
    click: (attrs) => listeners.click({ target: target(attrs) }),
    toggle: (kind, checked) => listeners.change({ target: { closest: (sel) => (sel.includes("data-kind") ? { dataset: { kind }, checked } : null) } }),
  };
}

const cells = (html) => html.split("<td").slice(1);
const cellFor = (html, start, day) => cells(html)[day];

test("日子的加減不受時區和日光節約影響", () => {
  const { PR } = setup();
  const { dayNum, fromNum, shiftMonth } = PR.calendarDays;
  assert.equal(fromNum(dayNum("2026-03-08") + 1), "2026-03-09");
  assert.equal(fromNum(dayNum("2026-12-31") + 1), "2027-01-01");
  assert.equal(fromNum(dayNum("2024-02-28") + 1), "2024-02-29");
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  assert.equal(shiftMonth("2026-05", 0), "2026-05");
});

test("月曆格子：前後補滿整週、今天、新聞則數只算這個月的", async () => {
  const s = setup();
  await tick();
  assert.deepEqual(s.calls, ["/api/calendar?month=2026-12"]);
  const html = s.node("#calGrid").innerHTML;
  assert.equal(cells(html).length, 35);
  assert.match(cells(html)[0], /^ class="out"/);                      // 11/29
  assert.match(cells(html)[6], /aria-current="date"/);                // 12/5
  assert.match(cells(html)[2], /3 則/);                               // 12/1
  assert.doesNotMatch(cells(html)[1], /則/);                          // 11/30 不在這個月
  assert.equal((html.match(/<th scope="col">/g) || []).length, 7);
  assert.match(s.node("#calTitle").textContent, /2026/);
  assert.ok(s.replaced[0].endsWith("?month=2026-12"));
});

test("Fed 會議兩天加上台灣日期的決議，央行一天", async () => {
  const s = setup();
  await tick();
  const html = s.node("#calGrid").innerHTML;
  assert.match(cellFor(html, 0, 9), /Fed 會議第 1 天/);              // 12/8
  assert.match(cellFor(html, 0, 10), /Fed 會議第 2 天/);             // 12/9
  assert.match(cellFor(html, 0, 11), /class="cal-ev fomc decision"[^>]*>03:00 Fed 利率決議/);  // 台北 12/10 03:00
  assert.match(cellFor(html, 0, 18), /台灣央行理監事會/);              // 12/17
});

test("側欄預設選下一個會議：台北時間、倒數、SEP、來源", async () => {
  const s = setup();
  await tick();
  const side = s.node("#calSide").innerHTML;
  assert.match(side, /Fed 利率會議（FOMC）/);
  assert.match(side, /還有 5 天/);
  assert.match(side, /附經濟預測（SEP）/);
  assert.match(side, /美東 .*12\/9.*14:00/);
  assert.match(side, /台灣 .*12\/10.*03:00/);
  assert.match(side, /href="https:\/\/www\.federalreserve\.gov\/monetarypolicy\/fomccalendars\.htm" target="_blank" rel="noopener noreferrer"/);
  assert.match(s.node("#calGrid").innerHTML, /data-ev="fomc-2026-12-09" aria-pressed="true"/);
});

test("點央行的會議換側欄；關掉 Fed 篩選時改選央行", async () => {
  const s = setup();
  await tick();
  s.click({ ev: "cbc-2026-12-17" });
  let side = s.node("#calSide").innerHTML;
  assert.match(side, /台灣央行理監事聯席會議/);
  assert.match(side, /還沒連上官網檢查過/);
  assert.deepEqual(s.focused, ['[data-ev="cbc-2026-12-17"]']);
  s.click({ ev: "fomc-2026-12-09" });
  s.toggle("fomc", false);
  assert.doesNotMatch(s.node("#calGrid").innerHTML, /Fed/);
  side = s.node("#calSide").innerHTML;
  assert.match(side, /台灣央行理監事聯席會議/);
  s.toggle("cbc", false);
  assert.match(s.node("#calSide").innerHTML, /這個月沒有 Fed 或台灣央行的會議/);
});

test("上一個月、下一個月、今天", async () => {
  const s = setup();
  await tick();
  s.click({ step: "1" });
  await tick();
  s.click({ step: "-1" });
  await tick();
  s.click({ step: "0" });
  await tick();
  assert.deepEqual(s.calls, ["/api/calendar?month=2026-12", "/api/calendar?month=2027-01", "/api/calendar?month=2026-12", "/api/calendar?month=2026-12"]);
});

test("網址的月份不合法時用這台電腦的月份", async () => {
  const s = setup({ href: "http://127.0.0.1/calendar?month=2026-13" });
  await tick();
  assert.match(s.calls[0], /^\/api\/calendar\?month=\d{4}-(0[1-9]|1[0-2])$/);
});

test("不信任的內容：跳脫、不是 https 的來源不做成連結", async () => {
  const evil = structuredClone(DECEMBER);
  evil.events[1].id = 'cbc-"><img src=x>';
  evil.events[1].source = "javascript:alert(1)";
  const s = setup({ api: () => evil });
  await tick();
  s.click({ ev: 'cbc-"><img src=x>' });
  assert.doesNotMatch(s.node("#calGrid").innerHTML, /<img/);
  assert.doesNotMatch(s.node("#calSide").innerHTML, /javascript:/);
});

test("載入失敗：顯示原因和重試，重試再抓一次", async () => {
  let fail = true;
  const s = setup({ api: () => { if (fail) throw new Error("伺服器沒回應"); return structuredClone(DECEMBER); } });
  await tick();
  assert.match(s.node("#calGrid").innerHTML, /載入不了月曆：伺服器沒回應/);
  assert.match(s.node("#calGrid").innerHTML, /data-retry/);
  fail = false;
  s.click({ retry: "" });
  await tick();
  assert.equal(s.calls.length, 2);
  assert.match(s.node("#calGrid").innerHTML, /<table class="cal">/);
});

test("比較晚的請求先回來時，舊的回應不蓋掉", async () => {
  const waits = [];
  const s = setup({ api: (url) => new Promise((resolve) => waits.push(() => resolve({ ...structuredClone(DECEMBER), month: url.slice(-7) }))) });
  await tick();
  s.click({ step: "1" });
  await tick();
  waits[1]();
  await tick();
  waits[0]();
  await tick();
  assert.equal(s.replaced.at(-1).slice(-7), "2027-01");
  assert.match(s.node("#calTitle").textContent, /2027/);
});

test("伺服器一直不回：20 秒後放棄，顯示重試；計時器有清掉", async () => {
  const pending = [];
  const cleared = [];
  const timers = { setTimeout: (fn, ms) => { pending.push({ fn, ms }); return pending.length; }, clearTimeout: (id) => cleared.push(id) };
  const s = setup({ timers, api: (url, opts) => new Promise((resolve, reject) => opts.signal.addEventListener("abort", () => reject(new Error("逾時")))) });
  await tick();
  assert.deepEqual(pending.map((p) => p.ms), [20000]);
  pending[0].fn();
  await tick();
  assert.match(s.node("#calGrid").innerHTML, /載入不了月曆：逾時/);
  assert.deepEqual(cleared, [1]);
});

test("相關新聞：選到的會議讀一次，新的在前，標題連到閱讀器，媒體、時間、主題", async () => {
  const s = setup();
  await tick();
  await tick();
  assert.deepEqual(s.newsCalls, ["/api/calendar/news?event=fomc-2026-12-09"]);
  const side = s.node("#calSide").innerHTML;
  assert.match(side, /<h3 id="calNewsTitle" tabindex="-1">相關新聞<\/h3><span class="chip">AI 判斷<\/span>/);
  assert.match(side, /2 則/);
  assert.ok(side.indexOf("item0002") < side.indexOf("item0001"));
  assert.match(side, /<a href="\/read\/item0002">（範例）美債殖利率在 Fed 會議前走升<\/a><div class="meta">範例財經 · [^<]*12\/4[^<]* · 市場行情<\/div>/);
  assert.match(side, /aria-label="「（範例）Fed 會前：市場押注按兵不動」和這場會議不相關，拿掉"/);
  s.click({ ev: "cbc-2026-12-17" });
  await tick();
  s.click({ ev: "fomc-2026-12-09" });
  await tick();
  assert.deepEqual(s.newsCalls, ["/api/calendar/news?event=fomc-2026-12-09", "/api/calendar/news?event=cbc-2026-12-17"]);  // 讀過的不再讀
});

test("沒有相關新聞時說明怎麼會有", async () => {
  const s = setup({ newsApi: () => ({ items: [], total: 0 }) });
  await tick();
  await tick();
  assert.match(s.node("#calSide").innerHTML, /還沒有新聞掛在這場會議下/);
});

test("AI 掛新聞沒開時不顯示相關新聞欄", async () => {
  const s = setup({ newsApi: () => ({ enabled: false, items: [], total: 0 }) });
  await tick();
  await tick();
  const side = s.node("#calSide").innerHTML;
  assert.doesNotMatch(side, /cal-news|相關新聞|還沒有新聞掛在/);
  assert.match(side, /Fed 利率會議/);  // 會議本身照樣顯示
});

test("「不相關」：記下之後才拿掉，焦點到下一則，狀態列說拿掉了哪則", async () => {
  const s = setup();
  await tick();
  await tick();
  await s.click({ unrelated: "item0002" });
  assert.deepEqual(JSON.parse(JSON.stringify(s.posts)), [{ url: "/api/calendar/unrelated", body: { item: "item0002", event: "fomc-2026-12-09" } }]);
  const side = s.node("#calSide").innerHTML;
  assert.doesNotMatch(side, /item0002/);
  assert.match(side, /1 則/);
  assert.deepEqual(s.focused, ["unrelated:item0001"]);
  assert.equal(s.node("#calStatus").textContent, "已拿掉「（範例）美債殖利率在 Fed 會議前走升」");
  await s.click({ unrelated: "item0001" });
  assert.match(s.node("#calSide").innerHTML, /還沒有新聞掛在這場會議下/);
  assert.deepEqual(s.focused, ["unrelated:item0001", "#calNewsTitle"]);  // 最後一則拿掉：焦點回標題
});

test("「不相關」沒記成功：清單不動，提示原因", async () => {
  const s = setup({ post: () => { throw new Error("找不到這則資料。"); } });
  await tick();
  await tick();
  await s.click({ unrelated: "item0002" });
  assert.match(s.node("#calSide").innerHTML, /item0002/);
  assert.deepEqual(s.toasts, ["沒拿掉：找不到這則資料。"]);
});

test("相關新聞讀不到：顯示原因和重試；連結只接受閱讀器網址", async () => {
  let fail = true;
  const evil = structuredClone(NEWS);
  evil.items[0].reader_url = "javascript:alert(1)";
  evil.items[0].title_zh = "<img src=x onerror=1>";
  const s = setup({ newsApi: () => { if (fail) throw new Error("逾時"); return evil; } });
  await tick();
  await tick();
  assert.match(s.node("#calSide").innerHTML, /讀不到相關新聞：逾時 <button class="btn line" type="button" data-news-retry>/);
  fail = false;
  s.click({ news: "" });
  await tick();
  await tick();
  const side = s.node("#calSide").innerHTML;
  assert.equal(s.newsCalls.length, 2);
  assert.doesNotMatch(side, /javascript:|<img/);
  assert.match(side, /&lt;img src=x onerror=1&gt;/);
});

test("換月份重讀相關新聞（之後才掛上的看得到）", async () => {
  const s = setup();
  await tick();
  await tick();
  s.click({ step: "1" });
  await tick();
  s.click({ step: "-1" });
  await tick();
  await tick();
  assert.equal(s.newsCalls.filter((u) => u.endsWith("fomc-2026-12-09")).length, 2);
});
