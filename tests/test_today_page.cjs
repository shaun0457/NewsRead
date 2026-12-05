/* Ticket 15：今日新聞頁的畫面邏輯（查詢參數、篩選、各狀態、跳脫、上限），和載入流程（過期回應、錯誤、逾時、焦點）。 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function load(extra = {}) {
  const PR = Object.assign({
    lang: "zh-TW",
    t: (s, values = {}) => s.replace(/\{(\w+)\}/g, (m, key) => values[key] ?? m),
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    $: () => null,
  }, extra);
  const context = { window: { PR }, document: { addEventListener() {} }, setTimeout, clearTimeout, AbortController };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/today/app.js"), "utf8"), context);
  return PR.today;
}
const X = load();
const base = () => ({ status: "ready", levels: ["high", "mid", "none"], entity: "", limit: 50, items: [], counts: {}, entities: [], total: 0, more: false, truncated: false });
const ITEM = {
  id: "abc123", title: "<b>範例</b> 新聞", publisher: "範例通訊社", at: "2026-11-12T01:00:00+00:00", state: "done", importance: "high",
  preview_only: false, stale: false, retrospective: false,
  top: { kind: "thesis", id: "T-1", relation: "strengthens", importance: "high", confidence: "high", reason: "營收成長 <script>" },
  entities: [{ id: "E-1", name: "範例科技", relation: "bull", importance: "high", noise_kind: null, confidence: "mid", reason: "年增 30%" }],
  theses: [{ id: "T-1", theme_id: "E-2", theme_name: "AI 伺服器", claim: "需求兩年向上", relation: "strengthens", grade: "B", importance: "high",
             noise_kind: null, confidence: "high", reason: "公司公告營收成長" },
           { id: "T-2", theme_id: "E-2", theme_name: "AI 伺服器", claim: "資本支出下修", relation: "related_no_change", grade: "C", importance: "noise",
             noise_kind: "short_term", confidence: "low", reason: "只是短期波動" }],
};

test("params keep the level order, cap the limit and only send an entity when chosen", () => {
  const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));
  same(X.params(base()), { importance: "high,mid,none", limit: 50 });
  const s = Object.assign(base(), { levels: ["noise", "high"], entity: "E-" + "a".repeat(32), limit: 9999 });
  same(X.params(s), { importance: "high,noise", limit: 200, entity: "E-" + "a".repeat(32) });
  same(X.params(Object.assign(base(), { levels: [] })), { importance: "high,mid,none", limit: 50 });
});

test("toggling a level ignores unknown values and nextLimit stops at the maximum", () => {
  const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));
  same(X.toggleLevel(["high"], "low"), ["high", "low"]);
  same(X.toggleLevel(["high", "low"], "high"), ["low"]);
  same(X.toggleLevel(["high"], "bogus"), ["high"]);
  assert.equal(X.nextLimit(50), 100);
  assert.equal(X.nextLimit(180), 200);
  assert.equal(X.nextLimit(200), 200);
});

test("a row links to the reader, shows the importance and the AI reason, and escapes text", () => {
  const html = X.rowHtml(ITEM);
  assert.match(html, /href="\/read\/abc123"/);
  assert.match(html, /class="imp h">高</);
  assert.match(html, /營收成長 &lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;b&gt;範例&lt;\/b&gt; 新聞/);
  assert.equal(X.readerHref("a/b c"), "/read/a%2Fb%20c");
});

test("detail lists the judgment against every thesis, then every entity", () => {
  const html = X.detailHtml(ITEM);
  assert.match(html, /<details/);
  assert.match(html, /需求兩年向上/);
  assert.match(html, /資本支出下修/);
  assert.match(html, /有關但不改變/);
  assert.match(html, /短期波動/);
  assert.match(html, /題材：AI 伺服器/);
  assert.match(html, /相對於每個追蹤對象的判斷/);
  assert.match(html, /範例科技/);
  assert.equal(X.detailHtml({ theses: [], entities: [] }), "");
});

test("unclassified rows say why there is no AI view and have no detail", () => {
  const html = X.rowHtml({ id: "p1", title: "等待中", at: "2026-11-12T01:00:00+00:00", state: "pending", importance: "none", top: null, entities: [], theses: [] });
  assert.match(html, /等待 AI 分類/);
  assert.match(html, /class="imp u" title="沒有重要度"><span aria-hidden="true">無<\/span><span class="sr-only">沒有重要度<\/span><\/span>/);
  assert.doesNotMatch(html, /<details/);
  assert.match(X.rowHtml({ id: "f1", title: "x", at: "", state: "failed", importance: "none", top: null }), /分類失敗/);
});

test("view states: loading, error with retry, empty day, empty filter, list", () => {
  assert.match(X.viewHtml(Object.assign(base(), { status: "loading" })), /aria-busy/);
  const error = X.viewHtml(Object.assign(base(), { status: "error", error: "network" }));
  assert.match(error, /data-act="retry"/);
  assert.match(error, /data-act="reset"/);
  assert.match(error, /連不上 NewsRead 本機服務/);
  assert.match(error, /data-level="high"/);  // 錯誤時篩選還在，可以改條件
  assert.match(X.viewHtml(Object.assign(base(), { status: "error", error: "toString" })), /本機資料庫暫時讀不到/);
  const empty = X.viewHtml(base());
  assert.match(empty, /今天還沒有資料/);
  assert.match(empty, /href="\/entities"/);
  assert.match(empty, /data-act="paste"/);
  const filtered = X.viewHtml(Object.assign(base(), { counts: { low: 3 } }));  // 今天有資料，只是這個篩選沒有
  assert.match(filtered, /這個篩選沒有資料/);
  const list = X.viewHtml(Object.assign(base(), { items: [ITEM], total: 1, counts: { high: 1 }, entities: [{ id: "E-1", name: "範例科技", count: 1 }] }));
  assert.match(list, /顯示 1 \/ 1 則/);
  assert.match(list, /data-level="high" checked/);
  assert.match(list, /data-level="low">/);
  assert.match(list, /data-entity="E-1"/);
  assert.match(list, /揭露紀錄/);
  assert.match(list, /aria-label="篩選"/);
});

test("rows are grouped by importance and noise is collapsed", () => {
  const noise = Object.assign({}, ITEM, { id: "n1", importance: "noise" });
  const mid = Object.assign({}, ITEM, { id: "m1", importance: "mid" });
  const html = X.viewHtml(Object.assign(base(), { items: [ITEM, mid, noise], total: 3, counts: { high: 1, mid: 4, noise: 1 } }));
  assert.ok(html.indexOf("重要") < html.indexOf("值得看") && html.indexOf("值得看") < html.indexOf("AI 判為雜訊"));
  assert.match(html, /共 4 則 · 顯示 1/);
  assert.match(html, /<details class="group noise-group" data-id="group:noise"><summary/);
  assert.match(html, /data-i="2"/);
});

test("unknown publish time is labelled as import time and odd levels fall back safely", () => {
  assert.match(X.rowHtml(Object.assign({}, ITEM, { time_known: false })), /\d\d:\d\d 匯入/);
  assert.doesNotMatch(X.rowHtml(Object.assign({}, ITEM, { time_known: true })), /匯入/);
  assert.match(X.rowHtml(Object.assign({}, ITEM, { importance: "constructor" })), /class="imp u"/);
});

test("error kinds are fixed codes, never the raw message", () => {
  assert.equal(X.errorKind(new Error("x"), true), "timeout");
  assert.equal(X.errorKind(new Error("offline")), "network");
  assert.equal(X.errorKind(Object.assign(new Error("bad"), { status: 400 })), "bad");
  assert.equal(X.errorKind(Object.assign(new Error("boom"), { status: 500 })), "server");
  assert.equal(X.errorKind(Object.assign(new Error("bad token"), { status: 403 })), "expired");
});

/* ---------- 載入流程：假的 #view 和 PR.api ---------- */
function page(api, opts = {}) {
  const focused = [];
  const el = (sel, data) => ({ dataset: data || {}, focus() { focused.push(sel); } });
  const missing = opts.missing || (() => false);
  const view = { innerHTML: "", attrs: {}, setAttribute(k, v) { this.attrs[k] = v; },
                 querySelector: (sel) => (missing(sel) ? null : (opts.el || el)(sel)),
                 querySelectorAll: (sel) => (sel === "input[data-entity]" ? [el("entity:E-1", { entity: "E-1" })] : (opts.all ? opts.all(sel) : [])) };
  const calls = [];
  const P = load({ $: (sel) => (sel === "#view" ? view : null), api: (p, opts) => { calls.push({ p, opts }); return api(opts, calls.length); } });
  return { P, view, calls, focused };
}
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const more = { target: { closest: () => ({ dataset: { act: "more" } }) } };

test("loads with POST and drops a stale response", async () => {
  const first = deferred(), second = deferred();
  const { P, calls } = page((opts, n) => (n === 1 ? first.promise : second.promise));
  const a = P.load(true);
  const b = P.onChange({ target: { dataset: { level: "low" } } });
  second.resolve({ items: [{ id: "new" }], counts: {}, entities: [], total: 1 });
  await b;
  first.resolve({ items: [{ id: "old" }], counts: {}, entities: [], total: 1 });
  await a;
  assert.equal(calls[0].p, "/api/today");
  assert.equal(calls[0].opts.method, "POST");
  assert.equal(calls[1].opts.body.importance, "high,mid,none,low");
  assert.deepEqual(P.state.items.map((i) => i.id), ["new"]);
  assert.equal(P.state.busy, false);
});

test("at least one level stays checked", async () => {
  const { P, calls } = page(() => Promise.resolve({ items: [], counts: {}, entities: [] }));
  P.state.levels = ["high"];
  const box = { dataset: { level: "high" }, checked: false };
  await P.onChange({ target: box });
  assert.equal(box.checked, true);
  assert.equal(calls.length, 0);
});

test("focus returns to the changed control and to the first new row after show more", async () => {
  const { P, focused } = page(() => Promise.resolve({ items: [], counts: {}, entities: [{ id: "E-1", name: "範例科技", count: 1 }] }));
  await P.onChange({ target: { dataset: { level: "low" } } });
  assert.equal(focused.at(-1), 'input[data-level="low"]');
  await P.onChange({ target: { dataset: { entity: "E-1" } } });
  assert.equal(focused.at(-1), "entity:E-1");
  P.state.items = [{ id: "a" }, { id: "b" }];
  await P.onClick(more);
  assert.equal(focused.at(-1), '.story[data-i="2"] .t a');
});

test("focus falls back to a control when the new row is missing, and retry keeps focus on retry", async () => {
  let r = page(() => Promise.reject(new Error("offline")), { missing: (sel) => sel.startsWith(".story") || sel === "[data-act=more]" });
  r.P.state.items = [{ id: "a" }];
  await r.P.onClick(more);
  assert.equal(r.focused.at(-1), "[data-act=retry]");
  r = page(() => Promise.reject(new Error("offline")));
  await r.P.onClick({ target: { closest: () => ({ dataset: { act: "retry" } }) } });
  assert.equal(r.focused.at(-1), "[data-act=retry]");
});

test("open detail and the noise group stay open after a re-render, and focus opens a folded group", async () => {
  const fold = { open: false };
  const groups = [{ dataset: { id: "group:noise" }, open: false }, { dataset: { id: "abc" }, open: false }];
  const all = (sel) => (sel === "details[open][data-id]" ? [{ dataset: { id: "group:noise" } }] : sel === "details[data-id]" ? groups : []);
  const target = (sel) => ({ dataset: {}, closest: () => fold, focus() { target.focused = sel; } });
  const { P } = page(() => Promise.resolve({ items: [], counts: {}, entities: [] }), { all, el: target });
  await P.onChange({ target: { dataset: { level: "low" } } });
  assert.equal(groups[0].open, true);
  assert.equal(groups[1].open, false);
  assert.equal(fold.open, true);
  assert.equal(target.focused, 'input[data-level="low"]');
});

test("a timeout while the body is read is an error, not an empty day", async () => {
  const r = page((opts) => new Promise((resolve) => opts.signal.addEventListener("abort", () => resolve({}))));
  r.P.timeoutMs = 20;
  await r.P.load();
  assert.equal(r.P.state.status, "error");
  assert.equal(r.P.state.error, "timeout");
});

test("a chosen entity that drops out of the facets keeps its name", async () => {
  const { P } = page(() => Promise.resolve({ items: [], counts: {}, entities: [] }));
  P.state.entities = [{ id: "E-1", name: "範例科技", count: 3 }];
  await P.onChange({ target: { dataset: { entity: "E-1" } } });
  assert.deepEqual(P.state.entities.map((e) => e.name), ["範例科技"]);
});

test("errors become a fixed kind and the wait is capped by a timeout", async () => {
  let r = page(() => Promise.reject(Object.assign(new Error("secret C:/x"), { status: 400 })));
  await r.P.load();
  assert.equal(r.P.state.error, "bad");
  assert.doesNotMatch(r.view.innerHTML, /secret/);
  r = page((opts) => new Promise((resolve, reject) => opts.signal.addEventListener("abort", () => reject(new Error("aborted")))));
  r.P.timeoutMs = 20;
  await r.P.load();
  assert.equal(r.P.state.status, "error");
  assert.equal(r.P.state.error, "timeout");
  assert.equal(r.P.state.busy, false);
});

test("show more is ignored while a request is running", async () => {
  const pending = deferred();
  const { P, calls } = page(() => pending.promise);
  const first = P.load(true);
  assert.equal(P.state.busy, true);
  P.onClick(more);
  assert.equal(calls.length, 1);
  pending.resolve({ items: [], counts: {}, entities: [] });
  await first;
});

test("the show-more button stops at the maximum and then asks for a narrower filter", () => {
  const some = { items: [ITEM], total: 120, more: true, counts: { high: 120 } };
  assert.match(X.viewHtml(Object.assign(base(), some, { limit: 50 })), /data-act="more"/);
  const capped = X.viewHtml(Object.assign(base(), some, { limit: 200 }));
  assert.doesNotMatch(capped, /data-act="more"/);
  assert.match(capped, /沒顯示的還有 119 則/);
  assert.match(X.viewHtml(Object.assign(base(), some, { truncated: true })), /只讀了最新的一部分，今天有些資料可能沒列出/);
});

test("pending rows and a banner say why triage waits when only a CLI with tools is found (ticket 104)", () => {
  const waiting = { id: "p1", title: "等待中", at: "2026-11-12T01:00:00+00:00", state: "pending", importance: "none", top: null, entities: [], theses: [] };
  const failed = Object.assign({}, waiting, { id: "f1", state: "failed" });
  const block = { reason: "no_tools", engines: ["codex"] };
  const S = Object.assign(base(), { items: [waiting, failed], total: 2, counts: { none: 2 }, pending: 12, triageBlock: block });
  const html = X.viewHtml(S);
  assert.match(html, /<div class="banner warn"><span class="ico">!<\/span><div>有 12 則等著分類，但現在沒有能分類的引擎：Codex CLI 可以閱讀和翻譯，不支援分類。分類要 Claude Code、API key 或本機模型。/);
  assert.match(html, /<a class="btn sm" href="\/settings#models">到設定的 AI 模型<\/a>/);
  assert.match(html, /等待 AI 分類：分類要 Claude Code、API key 或本機模型/);
  assert.match(html, /分類失敗/);  // 只有待分類的換說明
  const both = X.viewHtml(Object.assign({}, S, { triageBlock: { reason: "no_tools", engines: ["codex", "antigravity", "<x>"] } }));
  assert.match(both, /Codex CLI、Antigravity CLI 可以閱讀和翻譯/);  // 不認得的引擎名稱不顯示
  assert.match(X.viewHtml(Object.assign({}, S, { triageBlock: { reason: "no_tools", engines: [] } })), /有 12 則等著分類，但現在沒有能分類的引擎。分類要/);
  for (const quiet of [{ triageBlock: null }, { pending: 0 }, { triageBlock: { reason: "other" } }]) {
    const h = X.viewHtml(Object.assign({}, S, quiet));
    assert.doesNotMatch(h, /等著分類/);
    if (quiet.pending !== 0) assert.match(h, />等待 AI 分類<\/div>/);
  }
  assert.doesNotMatch(X.viewHtml(Object.assign({}, S, { status: "error", error: "network" })), /等著分類/);
  assert.match(X.rowHtml(waiting), />等待 AI 分類<\/div>/);  // 沒給狀態時照舊
});


test("one event from several sites shows a folded list of its sources (ticket 20)", () => {
  const item = Object.assign({}, ITEM, { sources: [
    { id: "w1", publisher: "範例<通訊社>", at: "2026-11-12T01:00:00+00:00", time_known: true, reader_url: "/read/w1" },
    { id: "abc123", publisher: "", at: "2026-11-12T02:30:00+00:00", time_known: false, reader_url: "/read/abc123" },
  ] });
  const html = X.sourcesHtml(item);
  assert.match(html, /<details class="sources" data-id="src:abc123"><summary[^>]*>2 家媒體<\/summary>/);
  assert.match(html, /href="\/read\/w1"><span data-no-i18n>範例&lt;通訊社&gt;<\/span><\/a> <span class="muted">09:00<\/span>/);
  assert.match(html, /href="\/read\/abc123" aria-current="true">來源不明<\/a> <span class="muted">10:30 匯入<\/span> <span class="muted">目前顯示<\/span>/);
  assert.doesNotMatch(html, /<通訊社>/);
  assert.match(X.rowHtml(item), /<\/div><details class="sources"/);
  assert.equal(X.sourcesHtml(Object.assign({}, ITEM, { sources: [{ id: "abc123", publisher: "x", at: "" }] })), "");
  assert.equal(X.sourcesHtml(ITEM), "");
  assert.doesNotMatch(X.rowHtml(ITEM), /class="sources"/);
});

// Ticket 161：英文新聞翻好後主標題是中文、原文在下面，挑法和資料庫一樣（PR.titles）
test("translated English news shows the Chinese title with the original below", () => {
  const util = { PR: { lang: "zh-TW", t: (s) => s } };
  const uctx = { window: util, document: { addEventListener() {}, documentElement: { lang: "zh-TW" } }, localStorage: { getItem() { return null; }, setItem() {} }, navigator: {}, location: { pathname: "/today", search: "" } };
  try { vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/common/util.js"), "utf8"), uctx); } catch (e) { /* 只要 PR.titles */ }
  assert.equal(typeof util.PR.titles, "function");
  const T = load({ titles: util.PR.titles });
  const en = { ...ITEM, title: "Chips rally", title_en: "Chips rally", title_zh: "晶片股上漲", target: "zh-TW" };
  let html = T.rowHtml(en);
  assert.match(html, /data-no-i18n>晶片股上漲<\/a><div class="t-sub" lang="en" data-no-i18n>Chips rally<\/div><\/div>/);
  html = T.rowHtml({ ...ITEM, title: "台積電大漲", title_en: "台積電大漲", title_zh: "台積電大漲", target: "zh-TW" });
  assert.match(html, /data-no-i18n>台積電大漲<\/a><\/div>/);
  html = T.rowHtml({ ...ITEM, title: "Untranslated", title_en: "Untranslated", title_zh: "", target: "zh-TW" });
  assert.match(html, /data-no-i18n>Untranslated<\/a><\/div>/);
  assert.match(T.rowHtml({ ...en, title_en: "<i>x</i>" }), /&lt;i&gt;x&lt;\/i&gt;/);
  // 簡體原文轉成繁體：兩個標題不一樣，但原文本來就是中文，只顯示一行（gate F1）
  html = T.rowHtml({ ...ITEM, title: "台积电大涨", title_en: "台积电大涨", title_zh: "台積電大漲", target: "zh-TW", same_language: true });
  assert.match(html, /data-no-i18n>台積電大漲<\/a><\/div>/);
  assert.doesNotMatch(html, /t-sub|台积电/);
});

test("news added today but published earlier gets its own section after today's list (ticket 163)", () => {
  // 2026-11-10 03:05 UTC = 台北 11/10 11:05 發布；2026-11-12 07:30 UTC = 台北 15:30 匯入
  const old = { ...ITEM, id: "old1", title: "較早的範例新聞", at: "2026-11-10T03:05:00+00:00", added_at: "2026-11-12T07:30:00+00:00", importance: "mid" };
  const row = X.rowHtml(old, undefined, null, base(), true);
  assert.match(row, /<span>發布 11\/10\s11:05<\/span><span>今天 15:30 匯入<\/span>/);
  assert.doesNotMatch(row, /data-i=/);  // 不參與「顯示更多」的焦點
  assert.match(row, /營收成長 &lt;script&gt;/);  // AI 的看法照樣顯示、照樣跳脫

  const list = X.viewHtml({ ...base(), items: [ITEM], total: 1, counts: { high: 1 }, earlier: [old], earlierTotal: 1 });
  assert.ok(list.indexOf("顯示 1 / 1 則") < list.indexOf("今天加進來、較早發布的"));  // 在今天的列表後面
  assert.match(list, /<section class="group earlier" aria-labelledby="earlierTitle"><h2 class="section-title" id="earlierTitle">今天加進來、較早發布的 <span class="count">共 1 則<\/span><span class="hint">你今天加進來的，但不是今天的新聞<\/span><\/h2>/);
  assert.match(list, /data-i="0"/);
  assert.match(X.viewHtml({ ...base(), earlier: [old, { ...old, id: "old2" }], earlierTotal: 5 }), /共 5 則 · 顯示 2/);

  // 今天沒有資料、或這個篩選今天沒有：照樣有空狀態，較早發布的那區接在後面
  const empty = X.viewHtml({ ...base(), earlier: [old], earlierTotal: 1 });
  assert.ok(empty.indexOf("今天還沒有資料") < empty.indexOf("今天加進來、較早發布的"));
  const filtered = X.viewHtml({ ...base(), counts: { low: 2 }, earlier: [old], earlierTotal: 1 });
  assert.ok(filtered.indexOf("這個篩選沒有資料") < filtered.indexOf("今天加進來、較早發布的"));
  assert.doesNotMatch(X.viewHtml({ ...base(), items: [ITEM], total: 1, counts: { high: 1 } }), /較早發布/);
});

/* ---------- #198：還沒有追蹤對象、沒有重要度的說明、主題、重試 ---------- */
test("a classified row with no relation says the topic, and who set it", () => {
  const done = { id: "d1", title: "x", at: "2026-11-12T01:00:00+00:00", state: "done", importance: "none", top: null, entities: [], theses: [] };
  assert.match(X.rowHtml({ ...done, topic: "policy", topic_by: "ai" }), /<div class="why muted">AI 主題：政策與政治 · 分類時跟你的追蹤對象都無關<\/div>/);
  assert.match(X.rowHtml({ ...done, topic: "macro", topic_by: "user" }), /<div class="why muted">主題：總經與利率 · 分類時跟你的追蹤對象都無關<\/div>/);
  assert.match(X.rowHtml({ ...done, topic: "", topic_by: "" }), /<div class="why muted">分類時跟你的追蹤對象都無關<\/div>/);
  assert.match(X.rowHtml({ ...done, topic: "toString", topic_by: "ai" }), /<div class="why muted">分類時跟你的追蹤對象都無關<\/div>/);
  assert.doesNotMatch(X.rowHtml({ ...done, state: "pending", topic: "policy" }), /主題/);  // 主題只在分類完、跟追蹤對象無關時寫
});

test("a failed row can be retried; the button is named after the title", () => {
  const failed = { id: "f1", title: "<i>失敗</i>", at: "", state: "failed", importance: "none", top: null };
  const html = X.rowHtml(failed, undefined, 0, { ...base() });
  assert.match(html, /<article class="story" data-i="0" data-id="f1">/);
  assert.match(html, /<div class="why muted failed">分類失敗 · <button type="button" class="linkish" data-act="retry-item" data-id="f1">重試<span class="sr-only" data-no-i18n>：&lt;i&gt;失敗&lt;\/i&gt;<\/span><\/button><\/div>/);
  assert.match(X.rowHtml(failed, undefined, 0, { ...base(), retrying: "f1" }), /data-id="f1" aria-disabled="true">/);
  // #208：另一則在重試時，這一則的按鈕也標成不能按
  assert.match(X.rowHtml(failed, undefined, 0, { ...base(), retrying: "other" }), /data-id="f1" aria-disabled="true">/);
  assert.doesNotMatch(X.rowHtml(failed, undefined, 0, { ...base(), retrying: null }), /aria-disabled/);
  assert.match(X.rowHtml(failed, undefined, 0, { ...base(), retryFailed: "f1" }), /<\/button> <span class="retry-failed">重試沒有成功，等一下再試一次。<\/span>/);
  assert.doesNotMatch(X.rowHtml({ ...failed, state: "pending" }), /retry-item/);
});

test("the no-importance group says what it holds, and its short badge is only for the eye", () => {
  const waiting = { id: "p1", title: "x", at: "2026-11-12T01:00:00+00:00", state: "pending", importance: "none", top: null };
  const html = X.viewHtml({ ...base(), items: [waiting], total: 1, counts: { none: 1 } });
  assert.match(html, /<h2 class="section-title"><span class="imp u" aria-hidden="true">無<\/span> 沒有重要度 <span class="count">等 AI 分類、分類失敗，或跟你的追蹤對象都無關 · 共 1 則<\/span><\/h2>/);
  assert.match(html, /<input type="checkbox" data-level="none" checked> 沒有重要度 /);
  assert.match(X.viewHtml({ ...base(), items: [ITEM], total: 1, counts: { high: 1 } }), /<span class="imp h">高<\/span> 重要 <span class="count">共 1 則<\/span>/);
});

test("with nothing tracked, a card above the list says why and links to add one", () => {
  const waiting = { id: "p1", title: "x", at: "2026-11-12T01:00:00+00:00", state: "pending", importance: "none", top: null };
  const S = { ...base(), items: [waiting], total: 1, counts: { none: 1 }, tracked: 0 };
  const html = X.viewHtml(S);
  assert.match(html, /<article class="banner info tracked-hint" aria-labelledby="trackedHint"><div><h2 id="trackedHint">還沒有追蹤對象，所以 AI 還沒辦法排重要度<\/h2><p>重要度是相對你追蹤的公司、題材判斷的。/);
  assert.match(html, /<footer><a class="btn sm" href="\/entities">新增追蹤對象<\/a><\/footer><\/article>/);
  assert.ok(html.indexOf("tracked-hint") < html.indexOf("section-title"));
  assert.match(X.viewHtml({ ...S, items: [], total: 0, counts: { low: 1 } }), /tracked-hint[\s\S]*這個篩選沒有資料/);  // 篩選沒有資料：照樣說明
  assert.doesNotMatch(X.viewHtml({ ...S, items: [], total: 0, counts: {} }), /tracked-hint/);  // 今天沒有資料：空狀態已經有「新增追蹤對象」
  // #208：今天沒有新資料、只有較早發布的那幾則：說明卡放在空狀態上面
  const old = { id: "old1", title: "x", at: "2026-11-10T03:05:00+00:00", state: "done", importance: "none", top: null };
  const earlierOnly = X.viewHtml({ ...S, items: [], total: 0, counts: {}, earlier: [old], earlierTotal: 1 });
  assert.ok(earlierOnly.indexOf("tracked-hint") > -1 && earlierOnly.indexOf("tracked-hint") < earlierOnly.indexOf("今天還沒有資料"));
  assert.doesNotMatch(X.viewHtml({ ...S, tracked: 2, items: [], total: 0, counts: {}, earlier: [old], earlierTotal: 1 }), /tracked-hint/);
  // #210：說明卡已經有「新增追蹤對象」，空狀態只留「貼網址」；沒有說明卡時空狀態照舊有這個連結
  assert.equal((earlierOnly.match(/href="\/entities"/g) || []).length, 1);
  assert.match(earlierOnly, /<p class="acts"><button type="button" class="btn sm line" data-act="paste">/);
  const tracked = X.viewHtml({ ...S, tracked: 2, items: [], total: 0, counts: {}, earlier: [old], earlierTotal: 1 });
  assert.equal((tracked.match(/href="\/entities"/g) || []).length, 1);
  assert.equal((X.viewHtml({ ...S, items: [], total: 0, counts: {} }).match(/href="\/entities"/g) || []).length, 1);
  for (const tracked of [3, null, undefined]) assert.doesNotMatch(X.viewHtml({ ...S, tracked }), /tracked-hint/);  // 舊伺服器沒有這欄：不顯示
  assert.doesNotMatch(X.viewHtml({ ...S, status: "error", error: "server" }), /tracked-hint/);
});

test("tracked is read from the response; a missing value is not zero", async () => {
  let reply = { items: [], counts: {}, tracked: 0 };
  const { P } = page(() => Promise.resolve(reply));
  await P.load();
  assert.equal(P.state.tracked, 0);
  reply = { items: [], counts: {} };
  await P.load();
  assert.equal(P.state.tracked, null);
});

const retryClick = (id) => ({ target: { closest: () => ({ dataset: { act: "retry-item", id } }) } });

test("retrying a failed row posts to the triage retry, reloads and moves focus to its title", async () => {
  const { P, calls, focused } = page((opts, n) => Promise.resolve(n === 1 ? {} : { items: [], counts: {} }));
  await P.onClick(retryClick("f1"));
  assert.deepEqual(calls.map((c) => [c.p, c.opts.method]), [["/api/triage/f1/retry", "POST"], ["/api/today", "POST"]]);
  assert.equal(focused[0], '[data-act=retry-item][data-id="f1"]');  // 送出時焦點留在按鈕上
  assert.equal(focused.at(-1), '.story[data-id="f1"] .t a');
  assert.deepEqual([P.state.retrying, P.state.retryFailed], [null, null]);
});

test("a retry that is already done or gone just reloads; other failures stay on the button", async () => {
  for (const status of [400, 404]) {
    const r = page((opts, n) => (n === 1 ? Promise.reject(Object.assign(new Error("x"), { status })) : Promise.resolve({ items: [], counts: {} })));
    await r.P.onClick(retryClick("f1"));
    assert.equal(r.calls.length, 2, String(status));
    assert.equal(r.P.state.retryFailed, null);
  }
  for (const error of [Object.assign(new Error("C:/secret"), { status: 500 }), Object.assign(new Error("bad token"), { status: 403 }), new Error("offline")]) {
    const r = page(() => Promise.reject(error));
    r.P.state.status = "ready";
    await r.P.onClick(retryClick("f1"));
    assert.equal(r.calls.length, 1);  // 不重新載入：那則還是失敗，按鈕還在
    assert.deepEqual([r.P.state.retrying, r.P.state.retryFailed], [null, "f1"]);
    assert.equal(r.focused.at(-1), '[data-act=retry-item][data-id="f1"]');
    assert.doesNotMatch(r.view.innerHTML, /secret/);
  }
});

test("a retry waits at most the timeout, and a second click while it runs is ignored", async () => {
  const r = page((opts) => new Promise((resolve) => opts.signal.addEventListener("abort", () => resolve({}))));
  r.P.timeoutMs = 20;
  const first = r.P.onClick(retryClick("f1"));
  r.P.onClick(retryClick("f2"));
  assert.equal(r.calls.length, 1);
  await first;
  assert.deepEqual([r.P.state.retrying, r.P.state.retryFailed], [null, "f1"]);  // 逾時算沒成功，不當成功重新載入
  assert.equal(r.calls.length, 1);
});

test("the status line tells a failed retry, then goes back to the count", async () => {
  const live = { textContent: "" };
  const view = { innerHTML: "", setAttribute() {}, querySelector: () => null, querySelectorAll: () => [] };
  let fail = true;
  const P = load({ $: (sel) => (sel === "#view" ? view : sel === "#todayStatus" ? live : null),
                  api: (p) => (p.startsWith("/api/triage/") && fail ? Promise.reject(new Error("offline")) : Promise.resolve({ items: [], counts: {}, total: 0 })) });
  await P.load();
  await P.onClick(retryClick("f1"));
  assert.equal(live.textContent, "重試沒有成功，等一下再試一次。");
  fail = false;
  await P.onClick(retryClick("f1"));
  assert.equal(live.textContent, "顯示 0 / 0 則");
});

test("the earlier section is read from the response and survives odd data", async () => {
  const PR = { lang: "zh-TW", t: (s, v = {}) => s.replace(/\{(\w+)\}/g, (m, k) => v[k] ?? m), esc: (s) => String(s == null ? "" : s), $: () => null };
  const old = { ...ITEM, id: "old1", at: "2026-11-10T03:05:00+00:00", added_at: "2026-11-12T07:30:00+00:00" };
  let reply = { items: [], counts: {}, earlier: [old], earlier_total: 3 };
  PR.api = async () => reply;
  const T = load(PR);
  await T.load();
  assert.equal(T.state.earlier.length, 1);
  assert.equal(T.state.earlierTotal, 3);
  reply = { items: [], counts: {}, earlier: "bad", earlier_total: "x" };
  await T.load();
  assert.deepEqual([T.state.earlier.length, T.state.earlierTotal], [0, 0]);
  // 讀不出時間：不顯示日期，也不顯示壞掉的字
  const odd = T.rowHtml({ ...old, at: "not a time", added_at: "" }, undefined, null, T.state, true);
  assert.doesNotMatch(odd, /發布|匯入|Invalid/);
});

test("an earlier report merged into today's story shows its publish date, not just the time (gate F1)", () => {
  const S = { ...base(), date: "2026-11-12" };
  const merged = { ...ITEM, id: "old1", at: "2026-11-11T14:00:00+00:00", time_known: true,  // 台北 11/11 22:00
                   sources: [{ id: "old1", publisher: "範例社", at: "2026-11-11T14:00:00+00:00", time_known: true },
                             { id: "new1", publisher: "轉載社", at: "2026-11-12T00:00:00+00:00", time_known: true }] };
  const html = X.rowHtml(merged, undefined, 0, S);
  assert.match(html, /<div class="meta"><span data-no-i18n>範例通訊社<\/span><span>發布 11\/11\s22:00<\/span>/);
  assert.match(html, /範例社<\/span><\/a> <span class="muted">發布 11\/11\s22:00<\/span>/);
  assert.match(html, /轉載社<\/span><\/a> <span class="muted">08:00<\/span>/);  // 今天的照舊只寫時間
  assert.match(X.rowHtml({ ...ITEM, at: "2026-11-12T01:00:00+00:00" }, undefined, 0, S), /<span>09:00<\/span>/);
  assert.match(X.rowHtml(merged), /<span>22:00<\/span>/);  // 沒有日期資訊時照舊
});
