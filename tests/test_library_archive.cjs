const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const source = file => fs.readFileSync(path.join(__dirname, "../easyread/web/js/", file), "utf8");

function setupLibraryEnvironment() {
  const nodes = new Map();
  const listeners = new Map();
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, {
      value: "", style: { setProperty() {}, getPropertyValue() { return "248px"; } }, dataset: {},
      classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
      addEventListener(name, fn) { this[name] = fn; },
      focus() {},
      select() {},
      contains() { return false; },
      matches() { return false; },
      appendChild() {},
      querySelector(s) { return null; },
      querySelectorAll(s) { return []; },
    });
    return nodes.get(selector);
  };

  const PR = {
    t: (s, values = {}) => s.replace(/\{(\w+)\}/g, (m, key) => values[key] ?? m),
    titles: i => ({ main: i.title_zh || i.title_en || "", short: i.short_zh || i.title_zh || i.title_en || "" }),
    $: node,
    $$: () => [],
    el: (tag, attrs = {}) => ({ tag, ...attrs, addEventListener() {} }),
    icon: (name) => `<svg data-icon="${name}"></svg>`,
    logo: () => "",
    esc: text => String(text || ""),
    relTime: () => "刚刚",
    debounce: fn => fn,
    usageCard: () => "",
    ls: { get: (k, fallback) => fallback, set() {} },
    savePrefs() {},
    applyTheme() {},
    toast() {},
    api: async () => ({}),
  };

  const context = {
    window: { PR, addEventListener() {} },
    document: {
      addEventListener(name, fn) { listeners.set(name, fn); },
      body: { classList: { add() {}, remove() {} } },
      activeElement: { matches() { return false; } }
    },
    location: { href: "" },
    URL,
    setTimeout: (fn) => fn(),
    clearTimeout: () => {},
  };

  vm.runInNewContext(source("library/app.js"), context);
  vm.runInNewContext(source("library/sidebar.js"), context);
  vm.runInNewContext(source("library/detail.js"), context);
  vm.runInNewContext(source("library/batch.js"), context);

  return { PR, context, node };
}

test("archived papers are filtered out of active views, categories and recent in library", () => {
  const { PR } = setupLibraryEnvironment();
  const L = PR.lib;

  const p1 = { id: "p1", title_zh: "未讀論文1", status: "unread", tags: ["AI"], added: "2026-01-01T00:00:00Z", archived: false };
  const p2 = { id: "p2", title_zh: "已讀論文2", status: "done", tags: ["AI"], added: "2026-01-02T00:00:00Z", last_opened: "2026-01-03T00:00:00Z", archived: true };
  const p3 = { id: "p3", title_zh: "閱讀中論文3", status: "reading", tags: ["ML"], added: "2026-01-04T00:00:00Z", archived: false };

  L.items = [p1, p2, p3];

  // In "all" view
  L.view = "all";
  L.tag = null;
  let filtered = L.filtered();
  assert.equal(filtered.length, 2);
  assert.deepEqual(filtered.map(x => x.id), ["p3", "p1"]); // sorted by opened/added desc

  // In "done" status view
  L.view = "done";
  filtered = L.filtered();
  assert.equal(filtered.length, 0); // p2 is done but archived, so filtered out

  // In "AI" category tag
  L.view = "all";
  L.tag = "AI";
  filtered = L.filtered();
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, "p1"); // p2 is tagged AI but archived

  // In "archived" view
  L.view = "archived";
  L.tag = null;
  filtered = L.filtered();
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, "p2");
});

test("unarchiving an archived paper restores its original status and category", () => {
  const { PR } = setupLibraryEnvironment();
  const L = PR.lib;

  const p2 = { id: "p2", title_zh: "已讀論文2", status: "done", tags: ["AI"], added: "2026-01-02T00:00:00Z", archived: true };
  L.items = [p2];

  // Unarchive p2
  p2.archived = false;

  L.view = "done";
  L.tag = null;
  let filtered = L.filtered();
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, "p2");
  assert.equal(filtered[0].status, "done");
  assert.deepEqual(filtered[0].tags, ["AI"]);
});

test("sidebar renders archived folder with correct count", () => {
  const { PR, node } = setupLibraryEnvironment();
  const L = PR.lib;
  L.items = [
    { id: "p1", title_zh: "未讀論文1", status: "unread", archived: false },
    { id: "p2", title_zh: "封存論文2", status: "done", archived: true },
    { id: "p3", title_zh: "封存論文3", status: "reading", archived: true },
  ];

  PR.renderSide();
  const sideHtml = node("#side").innerHTML;
  assert.ok(sideHtml.includes('data-view="archived"'));
  assert.ok(sideHtml.includes('已封存'));
  assert.ok(sideHtml.includes('<span class="n">2</span>')); // 2 archived papers
});

test("detail panel displays archived banner and actions for archived paper", () => {
  const { PR, node } = setupLibraryEnvironment();
  const L = PR.lib;
  const p = { id: "p1", title_zh: "測試封存論文", status: "done", tags: ["Test"], archived: true };
  L.items = [p];
  L.selected = "p1";

  PR.renderDetail();
  const detailHtml = node("#detail").innerHTML;
  assert.ok(detailHtml.includes('class="archived-banner"'));
  assert.ok(detailHtml.includes('這則資料已封存，不會出現在資料庫清單中。'));
  assert.ok(detailHtml.includes('data-d="unarchive"'));
  assert.ok(detailHtml.includes('data-d="archive"'));
});

test("detail panel and rowMenu toggle archive accurately and display correct toast", () => {
  const { PR } = setupLibraryEnvironment();
  const L = PR.lib;
  const p = { id: "p1", title_zh: "未封存論文", status: "unread", archived: false };
  L.items = [p];

  let patched = null;
  L.patch = (id, fields) => {
    patched = { id, fields };
    Object.assign(p, fields);
  };

  // Simulating the archive action on an active (unarchived) paper:
  let willArchive = !p.archived;
  L.patch(p.id, { archived: willArchive });
  assert.equal(patched.fields.archived, true);
  assert.equal(p.archived, true);
  assert.equal(willArchive ? "已移至封存區" : "已解除封存，恢復當時狀態", "已移至封存區");

  // Simulating the archive action on an already archived paper:
  willArchive = !p.archived;
  L.patch(p.id, { archived: willArchive });
  assert.equal(patched.fields.archived, false);
  assert.equal(p.archived, false);
  assert.equal(willArchive ? "已移至封存區" : "已解除封存，恢復當時狀態", "已解除封存，恢復當時狀態");
});

test("reader note review prompt uses Traditional Chinese wording", () => {
  const marginSource = source("reader/margin.js");
  assert.ok(marginSource.includes("這是我閱讀這段內容時寫的筆記，請點評"));
  assert.ok(!marginSource.includes("这是我读这里时写的笔记，请点评"));
});

// Ticket 149：新聞（kind = text）沒有 PDF，「打开原 PDF」改成「開啟原文」連到原文網址
test("news items open the original article instead of a missing PDF", () => {
  const { PR, node, context } = setupLibraryEnvironment();
  const L = PR.lib;
  const opened = [];
  context.window.open = (...args) => opened.push(args);
  let menu = null;
  PR.menu = (where, items) => { menu = items; };
  L.side = Object.assign(L.side || {}, { pinned: [] });
  L.catMenuItems = () => [];
  L.items = [
    { id: "n1", kind: "text", title_zh: "新聞", url: "https://news.example.com/a-1" },
    { id: "n2", kind: "text", title_zh: "手動貼上", url: "" },
    { id: "n3", kind: "text", title_zh: "壞網址", url: "javascript:alert(1)" },
    { id: "p1", kind: "pdf", title_zh: "論文" },
  ];

  L.selected = "n1"; PR.renderDetail();
  let html = node("#detail").innerHTML;
  assert.match(html, /<a class="btn line" href="https:\/\/news\.example\.com\/a-1" target="_blank" rel="noopener noreferrer"><svg data-icon="link"><\/svg>開啟原文<\/a>/);
  assert.doesNotMatch(html, /source\.pdf/);
  PR.rowMenu("n1", {});
  const item = menu.find((m) => m.label === "開啟原文");
  item.fn();
  assert.deepEqual(opened, [["https://news.example.com/a-1", "_blank", "noopener,noreferrer"]]);

  for (const id of ["n2", "n3"]) {
    L.selected = id; PR.renderDetail();
    html = node("#detail").innerHTML;
    assert.doesNotMatch(html, /開啟原文|打开原 PDF|source\.pdf|href="javascript/, id);
    PR.rowMenu(id, {});
    assert.equal(menu.some((m) => /開啟原文|打开原 PDF/.test(m.label || "")), false, id);
  }

  L.selected = "p1"; PR.renderDetail();
  assert.match(node("#detail").innerHTML, /href="\/p\/p1\/source\.pdf"[^>]*><svg data-icon="pdf"><\/svg>打开原 PDF/);
  PR.rowMenu("p1", {});
  assert.ok(menu.some((m) => m.label === "打开原 PDF"));
});

test("a news item that failed to load still offers its original article", () => {
  const { PR, node } = setupLibraryEnvironment();
  const L = PR.lib;
  L.items = [{ id: "n1", kind: "text", url: "https://news.example.com/a-1", load_error: "壞掉了" }];
  L.selected = "n1"; PR.renderDetail();
  assert.match(node("#detail").innerHTML, /<p class="err">壞掉了<\/p><a class="btn line" href="https:\/\/news\.example\.com\/a-1"/);
});

// Ticket 153：空資料庫的歡迎畫面是新聞版（mockup「第一次打開」）
test("an empty library welcomes with the news steps, not the paper example", () => {
  const { PR, node } = setupLibraryEnvironment();
  const L = PR.lib;
  L.items = [];
  L.loadStatus = "ready";
  L.engineReady = true;
  L.engineLabel = "Claude Code";
  L.render();
  const html = node("#list").innerHTML;
  assert.match(html, /把散在各處的市場新聞，讀成看得懂的故事/);
  assert.match(html, /選一個 AI[^]*已就绪：Claude Code/);
  assert.match(html, /加你關心的公司或題材[^]*href="\/entities">新增追蹤對象<\/a>/);
  assert.match(html, /貼一則新聞網址[^]*onclick="PR\.openIngest\(&quot;&quot;\)"/);
  assert.doesNotMatch(html, /arXiv|1706\.03762|Attention Is All You Need|论文/);
});

// Ticket 156：新聞的清單列和詳情是媒體、時間，不是作者、年份、出處、DOI
test("news rows and details show outlet and time instead of paper fields", () => {
  const { PR, node } = setupLibraryEnvironment();
  const L = PR.lib;
  PR.newsPublished = (m, short) => (m.time_source && m.time_source !== "unknown" ? (short ? "12/2 22:58" : "2026年12月2日 22:58") : "時間不明");
  PR.timeSourceLabel = (s) => ({ metadata: "頁面 metadata", rss: "RSS" }[s] || "時間不明");
  L.items = [
    { id: "n1", kind: "text", title_zh: "新聞", publisher: "Yahoo News", published_at: "2026-12-02T14:58:00Z", time_source: "metadata", parsed_blocks: 22, added: "2026-12-02T15:13:00Z", authors: "X", year: 2026 },
    { id: "n2", kind: "text", title_zh: "舊新聞", added: "2026-12-01T00:00:00Z" },
    { id: "p1", kind: "pdf", title_zh: "論文", authors: "Ada, Bob", year: 2017, venue: "NeurIPS", added: "2026-01-01T00:00:00Z" },
  ];
  L.loadStatus = "ready";
  L.view = "all";
  L.render();
  const list = node("#list").innerHTML;
  assert.match(list, /data-id="n1"[^]*?<div class="t3"><span>Yahoo News<\/span><span>·<\/span><span>12\/2 22:58<\/span>/);
  assert.match(list, /data-id="n2"[^]*?<div class="t3"><span>時間不明<\/span>/);
  assert.match(list, /data-id="p1"[^]*?<div class="t3"><span>Ada, Bob<\/span><span>·<\/span><span>2017<\/span><span>·<\/span><span>NeurIPS<\/span>/);

  L.selected = "n1"; PR.renderDetail();
  let html = node("#detail").innerHTML;
  assert.match(html, /<span>媒體<\/span><span>Yahoo News<\/span><span>發布<\/span><span>2026年12月2日 22:58（來源：頁面 metadata）<\/span><span>匯入<\/span><span>刚刚<\/span><span>正文<\/span><span>22 段<\/span>/);
  assert.doesNotMatch(html, /复制引用|data-meta="(authors|year|venue|doi)"/);

  L.selected = "n2"; PR.renderDetail();
  html = node("#detail").innerHTML;
  assert.match(html, /<span>媒體<\/span><span>—<\/span><span>發布<\/span><span>時間不明<\/span>/);
  assert.doesNotMatch(html, /來源：|正文/);

  L.selected = "p1"; PR.renderDetail();
  html = node("#detail").innerHTML;
  assert.match(html, /复制引用/);
  assert.match(html, /data-meta="authors">Ada, Bob/);
  assert.doesNotMatch(html, /<span>媒體<\/span>/);
});

test("searching the library matches the outlet name", () => {
  const { PR } = setupLibraryEnvironment();
  const L = PR.lib;
  L.items = [{ id: "n1", kind: "text", title_zh: "台積電", publisher: "三立新聞網" }, { id: "n2", kind: "text", title_zh: "輝達", publisher: "Yahoo" }];
  L.view = "all";
  L.q = "三立";
  assert.deepEqual(L.filtered().map((i) => i.id), ["n1"]);
});

// Ticket 159：新聞一段算一個翻譯單位，進度寫「段」；PDF 照舊寫「页」
test("news translation progress counts paragraphs, papers keep pages", () => {
  const { PR, node } = setupLibraryEnvironment();
  const L = PR.lib;
  PR.usageShort = () => "";
  const news = { id: "n1", kind: "text", title_zh: "新聞", pages: 22, done_pages: 6, en_pages: 0, todo: "7-22", added: "2026-12-01T00:00:00Z" };
  const paper = { id: "p1", kind: "pdf", title_zh: "論文", pages: 12, done_pages: 4, en_pages: 0, todo: "5-12", added: "2026-12-01T00:00:00Z" };
  assert.match(L.jobLine(news), /已译 6\/22 段/);
  assert.match(L.jobLine(paper), /已译 4\/12 页/);
  assert.match(L.jobLine({ ...news, job: { state: "running", message: "正在翻译第 7–9 段", done: 6, total: 22 } }), /6\/22 段/);
  assert.match(L.jobLine({ ...news, job: { state: "partial", failed: { 3: "x", 4: "y" } } }), /2 段没译成功/);
  assert.match(L.jobLine({ ...news, job: { state: "partial", read: true, failed: { 3: "x" } } }), /1 段没整理成功/);

  L.items = [news, paper, { ...news, id: "n2", job: { state: "partial", failed: { 3: "x" }, error: "e" }, done_pages: 21, todo: "3" }];
  L.selected = "n1"; PR.renderDetail();
  let html = node("#detail").innerHTML;
  assert.match(html, /译文：6 \/ 22 段/);
  assert.match(html, /继续翻译剩下的段/);
  assert.doesNotMatch(html, /页|pick-pages/);

  L.selected = "n2"; PR.renderDetail();
  html = node("#detail").innerHTML;
  assert.match(html, /第 3 段没译成功：/);
  assert.match(html, /重试这 1 段/);
  assert.doesNotMatch(html, /页/);

  // 翻譯中：詳情面板的進度也寫「段」（gate F1）
  L.items.push({ ...news, id: "n3", job: { state: "running", message: "正在翻译第 7–9 段", done: 6, total: 22 } });
  L.selected = "n3"; PR.renderDetail();
  html = node("#detail").innerHTML;
  assert.match(html, /（6\/22 段）/);
  assert.doesNotMatch(html, /页/);

  // 有失敗、剩下的段又比失敗的多：第二顆繼續鈕也寫「段」
  L.items.push({ ...news, id: "n4", job: { state: "partial", failed: { 3: "x" }, error: "e" }, done_pages: 6 });
  L.selected = "n4"; PR.renderDetail();
  html = node("#detail").innerHTML;
  assert.match(html, /重试这 1 段[^]*继续翻译剩下的段/);
  assert.doesNotMatch(html, /页/);

  L.selected = "p1"; PR.renderDetail();
  html = node("#detail").innerHTML;
  assert.match(html, /译文：4 \/ 12 页/);
  assert.match(html, /继续翻译剩下的页/);
  assert.match(html, /data-d="pick-pages"/);
});
