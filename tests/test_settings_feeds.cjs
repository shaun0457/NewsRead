/* Ticket 19：設定頁「RSS 來源」區。 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function load() {
  const PR = {
    t: (s, vars) => String(s).replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? vars[k] : m)),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    shortTime: (iso) => (iso ? "T(" + iso + ")" : ""),
    $: () => null,
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/settings/feeds.js"), "utf8"),
    { window: { PR }, document: { addEventListener() {} } });
  return PR.settingsFeeds;
}
const F = load();
const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));  // vm 裡的物件跨 realm，用 JSON 比

const ok = { id: "a1", url: "https://news.example.com/rss", title: "範例財經新聞", last_attempt: "2026-12-02T14:30:00+08:00",
  last_success: "2026-12-02T14:30:00+08:00", failures: 0, error: null, error_message: "", next_at: "2026-12-02T14:45:00+08:00" };
const bad = { id: "b2", url: "https://weekly.example.org/feed.xml", title: "", last_attempt: "2026-12-02T14:30:00+08:00",
  last_success: null, failures: 3, error: "timeout", error_message: "連線逾時。", next_at: "2026-12-02T14:45:00+08:00" };
const fresh = { id: "c3", url: "https://example.substack.com/feed", title: "範例 Substack", last_attempt: null,
  last_success: null, failures: 0, error: null, error_message: "", next_at: null };

test("a healthy feed shows its title, URL, last success and a normal chip", () => {
  const h = F.html({ loaded: true, feeds: [ok], max: 200 });
  assert.match(h, /<th scope="row" data-no-i18n><span class="name">範例財經新聞<\/span><span class="sub num">https:\/\/news\.example\.com\/rss<\/span><\/th>/);
  assert.match(h, /T\(2026-12-02T14:30:00\+08:00\)/);
  assert.match(h, /<span class="chip ok">正常<\/span>/);
  assert.match(h, /data-act="retry" data-id="a1">立即抓取</);
  assert.match(h, /role="region" aria-labelledby="rss-title"/);
});

test("a failing feed says how many times in a row, why, and when it retries", () => {
  const h = F.html({ loaded: true, feeds: [bad], max: 200 });
  assert.match(h, /<span class="chip bad">連續 3 次失敗<\/span><span class="sub">連線逾時。 · 下次重試 T\(2026-12-02T14:45:00\+08:00\)<\/span>/);
  assert.match(h, /<span class="name">https:\/\/weekly\.example\.org\/feed\.xml<\/span><\/th>/);  // 沒有標題用網址，不重複列網址
  assert.match(h, /class="btn sm" data-act="retry" data-id="b2">立即重試</);
  assert.match(h, /還沒有/);
  const once = F.status(Object.assign({}, bad, { failures: 1 }), false, { failed: "抓取失敗" });
  assert.equal(once.label, "抓取失敗");
});

test("a feed that was never fetched waits for the first round", () => {
  const st = F.status(fresh, false, { pending: "等待第一次抓取", soon: "15 分鐘內會抓" });
  assert.equal(st.label, "等待第一次抓取");
  assert.equal(st.cls, "");
  assert.match(F.html({ loaded: true, feeds: [fresh], max: 200, busy: { c3: "fetch" } }), /抓取中…[\s\S]*data-id="c3" disabled/);
});

test("feed-controlled text is escaped", () => {
  const evil = Object.assign({}, ok, { id: 'x"><img src=x>', title: "<script>alert(1)</script>", url: "https://e.com/?a=<b>" });
  const h = F.html({ loaded: true, feeds: [evil], max: 200 });
  assert.doesNotMatch(h, /<script>|<img|<b>/);
  assert.match(h, /&lt;script&gt;/);
  assert.match(h, /data-id="x&quot;&gt;&lt;img src=x&gt;"/);
});

test("remove asks once in the page before it removes", () => {
  const first = F.html({ loaded: true, feeds: [ok], max: 200 });
  assert.match(first, /class="btn sm ghost" data-act="remove" data-id="a1" aria-label="移除 範例財經新聞">移除</);
  const confirm = F.html({ loaded: true, feeds: [ok], max: 200, busy: { a1: "confirm" } });
  assert.match(confirm, /class="btn sm danger" data-act="remove" data-id="a1" aria-label="確定移除？ 範例財經新聞">確定移除？</);
});

test("empty, loading and failed lists", () => {
  assert.match(F.html({ loaded: true, feeds: [], max: 200 }), /還沒有 RSS 來源/);
  assert.doesNotMatch(F.html({ loaded: false, feeds: [] }), /<table|還沒有 RSS 來源/);
  assert.match(F.html({ failed: true, feeds: [] }), /讀不到 RSS 清單/);
});

test("the add form has a visible label, URL-friendly input, and shows the server's error", () => {
  const h = F.html({ loaded: true, feeds: [], max: 200 });
  assert.match(h, /<label for="f-feed-url">RSS 網址<\/label>/);
  assert.match(h, /inputmode="url"[^>]*autocapitalize="none" autocorrect="off" spellcheck="false"/);
  assert.match(h, /<button type="submit" class="btn">＋ 新增<\/button>/);
  const err = F.html({ loaded: true, feeds: [], max: 200, error: "這不是 RSS 或 Atom。", url: "https://e.com" });
  assert.match(err, /aria-invalid="true"/);
  assert.match(err, /id="f-feed-err" aria-live="polite">這不是 RSS 或 Atom。</);
  assert.match(err, /value="https:\/\/e\.com"/);
  const adding = F.html({ loaded: true, feeds: [], max: 200, adding: true });
  assert.match(adding, /disabled>確認中…<\/button>/);
});

test("a full list disables adding and says the limit", () => {
  const h = F.html({ loaded: true, feeds: [ok, bad], max: 2 });
  assert.match(h, /最多 2 個來源/);
  assert.match(h, /<button type="submit" class="btn" disabled>/);
});

test("server 4xx messages are shown; 5xx and network errors get the generic line", () => {
  assert.equal(F.errorText({ status: 400, data: { error: "網址格式不對。" } }, "G"), "網址格式不對。");
  assert.equal(F.errorText({ status: 500, data: { error: "Traceback" } }, "G"), "G");
  assert.equal(F.errorText(new Error("Failed to fetch"), "G"), "G");
});

/* 流程：新增、移除、立即抓取。PR.api 換成假的，記下每個請求；計時器手動觸發。 */
function flow(routes) {
  const calls = [], toasts = [], timers = [];
  const PR = {
    t: (s, vars) => String(s).replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? vars[k] : m)),
    esc: (s) => String(s == null ? "" : s),
    shortTime: () => "",
    $: () => null,
    token: "tok",
    toast: (m) => toasts.push(m),
    api: async (url, opts) => {
      calls.push([url, opts && opts.body]);
      const r = routes[url];
      if (r instanceof Error) throw r;
      return typeof r === "function" ? r(opts) : r;
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/settings/feeds.js"), "utf8"),
    { window: { PR }, document: { addEventListener() {} },
      setTimeout: (fn) => { timers.push(fn); return timers.length; }, clearTimeout: () => {} });
  return { F: PR.settingsFeeds.flow, calls, toasts, timers };
}
const httpError = (status, error) => Object.assign(new Error(error), { status, data: { error } });

test("adding a feed lists it and fetches its first round right away", async () => {
  const feed = Object.assign({}, fresh, { id: "n1", title: "New Feed" });
  const fetched = Object.assign({}, feed, { last_attempt: "x", last_success: "x" });
  const t = flow({ "/api/feeds": { feed }, "/api/feeds/n1/retry": { feed: fetched, imported: 5 } });
  await t.F.add("  news.example.com/rss  ");
  await new Promise((r) => setImmediate(r));
  same(t.calls, [["/api/feeds", { url: "news.example.com/rss" }], ["/api/feeds/n1/retry", {}]]);
  assert.equal(t.F.state.feeds.length, 1);
  assert.equal(t.F.state.feeds[0].last_success, "x");
  assert.equal(t.F.state.url, "");
  assert.equal(t.F.state.busy.n1, undefined);
  same(t.toasts, ["已加入「New Feed」，正在抓最新的文章。", "匯入 5 則新文章。"]);
});

test("a refused add keeps the URL, shows the server's message and does not fetch", async () => {
  const t = flow({ "/api/feeds": httpError(400, "這個網址不是 RSS 或 Atom feed。") });
  await t.F.add("example.com");
  same(t.calls, [["/api/feeds", { url: "example.com" }]]);
  assert.equal(t.F.state.error, "這個網址不是 RSS 或 Atom feed。");
  assert.equal(t.F.state.url, "example.com");
  assert.equal(t.F.state.adding, false);
  assert.equal(t.F.state.feeds.length, 0);
  await t.F.add("   ");
  assert.equal(t.calls.length, 1);  // 空白不送
  assert.equal(t.F.state.error, "請貼上 RSS 網址。");
});

test("remove needs a second press within the confirm window", async () => {
  const t = flow({ "/api/feeds/a1/remove": { removed: "a1" } });
  t.F.state.feeds = [ok];
  await t.F.remove("a1");
  assert.equal(t.calls.length, 0);
  assert.equal(t.F.state.busy.a1, "confirm");
  t.timers.forEach((fn) => fn());  // 4 秒到了：回到原狀，還是要按兩下
  assert.equal(t.F.state.busy.a1, undefined);
  await t.F.remove("a1");
  assert.equal(t.calls.length, 0);
  await t.F.remove("a1");
  same(t.calls, [["/api/feeds/a1/remove", {}]]);
  assert.equal(t.F.state.feeds.length, 0);
  same(t.toasts, ["已移除「範例財經新聞」。已匯入的文章留在資料庫。"]);
});

test("fetch now reports a failed feed instead of 'no new articles'", async () => {
  const failed = Object.assign({}, ok, { error: "timeout", error_message: "連線逾時。", failures: 1 });
  const t = flow({ "/api/feeds/a1/retry": { feed: failed, imported: 0 } });
  t.F.state.feeds = [ok];
  await t.F.fetchNow("a1", false);
  same(t.toasts, ["抓取失敗：連線逾時。"]);
  assert.equal(t.F.state.feeds[0].error, "timeout");
  assert.equal(t.F.state.busy.a1, undefined);
});

test("fetch now: new articles, none, busy scheduler, network error", async () => {
  const t = flow({ "/api/feeds/a1/retry": { feed: ok, imported: 2 } });
  t.F.state.feeds = [ok];
  await t.F.fetchNow("a1", false);
  const none = flow({ "/api/feeds/a1/retry": { feed: ok, imported: 0 } });
  none.F.state.feeds = [ok];
  await none.F.fetchNow("a1", false);
  const busy = flow({ "/api/feeds/a1/retry": httpError(409, "正在抓取，請稍後再試。") });
  busy.F.state.feeds = [ok];
  await busy.F.fetchNow("a1", false);
  const down = flow({ "/api/feeds/a1/retry": new TypeError("Failed to fetch") });
  down.F.state.feeds = [ok];
  await down.F.fetchNow("a1", false);
  same([t.toasts, none.toasts, busy.toasts, down.toasts],
    [["匯入 2 則新文章。"], ["沒有新文章。"], ["正在抓取，請稍後再試。"], ["沒有成功，請再試一次。"]]);
  assert.equal(down.F.state.busy.a1, undefined);  // 失敗也要解除「抓取中」
});

test("load fills the list, and a first failure shows the error state", async () => {
  const t = flow({ "/api/feeds": { feeds: [ok, bad], interval: 900, max: 200 } });
  await t.F.load();
  assert.equal(t.F.state.feeds.length, 2);
  assert.equal(t.F.state.max, 200);
  assert.equal(t.F.state.loaded, true);
  const f = flow({ "/api/feeds": new TypeError("Failed to fetch") });
  await f.F.load();
  assert.equal(f.F.state.failed, true);
  assert.equal(f.F.state.loaded, false);
});
