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
