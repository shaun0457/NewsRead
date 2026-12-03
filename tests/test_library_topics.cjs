// 自動分類（ticket 176）：主題怎麼算、側欄怎麼列、拖曳和選單怎麼換、詳情怎麼顯示
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

// vm 裡建的陣列跟測試這邊不是同一個 Array，比之前先轉成普通的值
const plain = (x) => JSON.parse(JSON.stringify(x));
const source = (file) => fs.readFileSync(path.join(__dirname, "../easyread/web/js/", file), "utf8");

function setup() {
  const nodes = new Map();
  const listeners = new Map();
  const node = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, {
      value: "", innerHTML: "", style: { setProperty() {}, getPropertyValue() { return "248px"; } }, dataset: {},
      classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
      addEventListener(name, fn) { this[name] = fn; },
      focus() {}, select() {}, appendChild() {},
      contains() { return false; }, matches() { return false; },
      querySelector() { return null; }, querySelectorAll() { return []; },
    });
    return nodes.get(selector);
  };
  const toasts = [];
  const menus = [];
  const PR = {
    t: (s, values = {}) => s.replace(/\{(\w+)\}/g, (m, key) => values[key] ?? m),
    titles: (i) => ({ main: i.title_zh || "", short: i.short_zh || i.title_zh || "" }),
    $: node,
    $$: () => [],
    el: (tag, attrs = {}) => ({ tag, ...attrs, addEventListener() {} }),
    icon: (name) => `<svg data-icon="${name}"></svg>`,
    logo: () => "",
    esc: (text) => String(text == null ? "" : text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"),
    relTime: () => "剛剛",
    debounce: (fn) => fn,
    usageCard: () => "",
    ls: { get: (k, fallback) => fallback, set() {} },
    savePrefs() {}, applyTheme() {},
    toast: (msg, action) => toasts.push({ msg, action }),
    menu: (where, items) => menus.push({ where, items }),
    api: async () => ({}),
  };
  const context = {
    window: { PR, addEventListener() {} },
    document: {
      addEventListener(name, fn) { listeners.set(name, fn); },
      body: { classList: { add() {}, remove() {} } },
      activeElement: { matches() { return false; } },
    },
    location: { href: "" },
    URL,
    setTimeout: (fn) => fn(),
    clearTimeout: () => {},
  };
  for (const f of ["library/app.js", "library/cat-tree.js", "library/categories.js", "library/topics.js", "library/sidebar.js", "library/detail.js"]) {
    vm.runInNewContext(source(f), context);
  }
  const L = PR.lib;
  const patches = [];
  L.patchMany = (pairs) => { patches.push(pairs); pairs.forEach(([id, f]) => Object.assign(L.byId(id), f)); };
  L.render = () => {};
  return { PR, L, node, listeners, toasts, menus, patches };
}

const news = (id, extra = {}) => ({ id, kind: "text", title_zh: "新聞 " + id, status: "unread", tags: [], added: "2026-12-01T00:00:00Z", archived: false, ...extra });
const paper = (id) => ({ id, title_zh: "論文 " + id, status: "unread", tags: [], added: "2026-12-01T00:00:00Z", archived: false });

test("你改的主題優先，其次 AI 判斷的；不認得的值和 PDF 都算沒有主題", () => {
  const { L } = setup();
  assert.equal(L.topicOf(news("a", { topic: "macro", topic_ai: "markets" })), "macro");
  assert.equal(L.topicOf(news("b", { topic: "", topic_ai: "markets" })), "markets");
  assert.equal(L.topicOf(news("c", { topic: "bogus", topic_ai: "nope" })), "");
  assert.equal(L.topicOf({ ...paper("d"), topic_ai: "markets" }), "");
});

test("主題檢視只列這個主題的新聞，不列封存的和 PDF；未分類列沒有主題的新聞", () => {
  const { L } = setup();
  L.items = [
    news("n1", { topic_ai: "markets" }),
    news("n2", { topic: "markets", topic_ai: "company" }),
    news("n3", { topic_ai: "markets", archived: true }),
    news("n4"),
    { ...paper("p1"), topic_ai: "markets" },
  ];
  L.tag = null; L.q = "";
  L.view = "topic:markets";
  assert.deepEqual(plain(L.filtered().map((i) => i.id).sort()), ["n1", "n2"]);
  L.view = "topic:company";
  assert.deepEqual(plain(L.filtered().map((i) => i.id)), []);
  L.view = "topic:none";
  assert.deepEqual(plain(L.filtered().map((i) => i.id)), ["n4"]);
});

test("有新聞時側欄多一區「自動分類」：八個主題都列，未分類有東西才列，手動分類改叫「我的分類」", () => {
  const { PR, L, node } = setup();
  L.items = [news("n1", { topic_ai: "markets" }), news("n2", { topic_ai: "markets" })];
  PR.renderSide();
  let h = node("#side").innerHTML;
  assert.match(h, /自動分類/);
  assert.match(h, /我的分類/);
  assert.equal((h.match(/data-view="topic:/g) || []).length, 8);
  assert.doesNotMatch(h, /topic:none/);
  assert.match(h, /data-view="topic:markets"[^>]*>.*?<span class="n">2<\/span>/);

  L.items.push(news("n3"));
  PR.renderSide();
  h = node("#side").innerHTML;
  assert.match(h, /data-view="topic:none"/);
});

test("沒有新聞（只有 PDF）時不出現自動分類，分類標題照舊", () => {
  const { PR, L, node } = setup();
  L.items = [paper("p1")];
  PR.renderSide();
  const h = node("#side").innerHTML;
  assert.doesNotMatch(h, /自動分類|topic:/);
  assert.match(h, /<h3>分类/);
});

test("隱藏或置頂的主題不在自動分類區重複列；主題的選單不給「在側欄隱藏」", () => {
  const { PR, L, node, menus } = setup();
  L.items = [news("n1", { topic_ai: "markets" })];
  L.side.pinned = ["v:topic:markets"];
  PR.renderSide();
  const h = node("#side").innerHTML;
  assert.equal((h.match(/data-view="topic:markets"/g) || []).length, 1);  // 只在置頂裡
  assert.match(h, /data-pinrow/);
  node("#side").contextmenu({ target: { closest: () => ({ dataset: { view: "topic:markets" }, textContent: "市場行情 1" }) }, preventDefault() {}, clientX: 1, clientY: 1 });
  assert.deepEqual(plain(menus.at(-1).items.map((x) => x.label)), ["取消置顶"]);
});

function drag(listeners, side, id, view) {
  listeners.get("dragstart")({ target: { closest: () => ({ dataset: { id } }) }, dataTransfer: { setData() {} } });
  side.drop({ target: { closest: () => ({ dataset: { view }, classList: { remove() {} } }) }, preventDefault() {} });
}

test("把新聞拖到主題上就換過去，提示可以復原；拖到原本的主題不動", () => {
  const { L, node, listeners, toasts, patches } = setup();
  L.items = [news("n1", { topic_ai: "markets" })];
  drag(listeners, node("#side"), "n1", "topic:company");
  assert.deepEqual(plain(patches.at(-1)), [["n1", { topic: "company" }]]);
  assert.equal(L.topicOf(L.byId("n1")), "company");
  assert.equal(toasts.at(-1).msg, "已移到「公司與財報」");
  toasts.at(-1).action.fn();
  assert.deepEqual(plain(patches.at(-1)), [["n1", { topic: "" }]]);
  assert.equal(L.topicOf(L.byId("n1")), "markets");

  const before = patches.length;
  drag(listeners, node("#side"), "n1", "topic:markets");
  assert.equal(patches.length, before);
  assert.equal(toasts.at(-1).msg, "已經在「市場行情」了");
});

test("拖到未分類是交回 AI 判斷；PDF 拖到主題上不改，說只有新聞會分主題", () => {
  const { L, node, listeners, toasts, patches } = setup();
  L.items = [news("n1", { topic: "macro", topic_ai: "markets" }), paper("p1")];
  drag(listeners, node("#side"), "n1", "topic:none");
  assert.deepEqual(plain(patches.at(-1)), [["n1", { topic: "" }]]);
  assert.equal(toasts.at(-1).msg, "已交回 AI 判斷主題");
  const before = patches.length;
  drag(listeners, node("#side"), "p1", "topic:markets");
  assert.equal(patches.length, before);
  assert.equal(toasts.at(-1).msg, "只有新聞會分主題");
});

test("換主題選單：第一行寫 AI 判斷的，目前的打勾，改過的才有「交回 AI 判斷」", () => {
  const { L } = setup();
  L.items = [news("n1", { topic_ai: "markets" }), news("n2", { topic: "deals", topic_ai: "company" }), paper("p1")];
  let items = L.topicMenuItems("n1");
  assert.equal(items[0].label, "AI 判斷：市場行情");
  assert.equal(items[0].disabled, true);
  assert.deepEqual(plain(items.filter((x) => x.label && x.label.startsWith("✓")).map((x) => x.label)), ["✓ 市場行情"]);
  assert.ok(!items.some((x) => x.label === "交回 AI 判斷"));
  items = L.topicMenuItems("n2");
  assert.deepEqual(plain(items.filter((x) => x.label && x.label.startsWith("✓")).map((x) => x.label)), ["✓ 併購與資金"]);
  items.find((x) => x.label === "交回 AI 判斷").fn();
  assert.equal(L.byId("n2").topic, "");
  assert.deepEqual(plain(L.topicMenuItems("p1")), []);
});

test("詳情的主題列：AI 判斷或你改的，「改」按鈕標明是選單和哪一則", () => {
  const { L } = setup();
  let h = L.topicDetailHtml(news("n1", { topic_ai: "markets" }));
  assert.match(h, /市場行情/);
  assert.match(h, /<small>AI 判斷<\/small>/);
  assert.match(h, /aria-haspopup="menu"/);
  assert.match(h, /aria-label="改「新聞 n1」的主題"/);
  assert.doesNotMatch(h, /topicreset/);
  h = L.topicDetailHtml(news("n2", { topic: "deals", topic_ai: "company" }));
  assert.match(h, /你改的（AI 判斷：公司與財報）/);
  assert.match(h, /data-d="topicreset"/);
  assert.match(L.topicDetailHtml(news("n3")), /未分類.*AI 還沒分類/);
  assert.equal(L.topicDetailHtml(paper("p1")), "");
});

test("資料的右鍵選單：新聞有「換主題…」，PDF 沒有", () => {
  const { PR, L, menus } = setup();
  L.items = [news("n1", { topic_ai: "markets", url: "https://example.com/a" }), paper("p1")];
  PR.rowMenu("n1", { x: 0, y: 0 });
  const item = menus.at(-1).items.find((x) => x.label === "換主題…");
  assert.ok(item);
  item.fn();
  assert.equal(menus.at(-1).items[0].label, "AI 判斷：市場行情");
  PR.rowMenu("p1", { x: 0, y: 0 });
  assert.ok(!menus.at(-1).items.some((x) => x.label === "換主題…"));
});

// 詳情面板的按鈕：點了要真的接到選單和交回（不只是畫出按鈕）
function clickDetail(node, act) {
  const d = { dataset: { d: act } };
  return node("#detail").click({ target: { closest: (sel) => (sel === "[data-d]" ? d : null) } });
}

test("詳情按「改」打開這則的換主題選單，按「交回 AI 判斷」清掉你改的", async () => {
  const { L, node, menus, patches, toasts } = setup();
  L.items = [news("n1", { topic: "deals", topic_ai: "company" })];
  L.selected = "n1";
  await clickDetail(node, "topic");
  assert.equal(menus.at(-1).items[0].label, "AI 判斷：公司與財報");
  assert.equal(menus.at(-1).where.dataset.d, "topic");
  await clickDetail(node, "topicreset");
  assert.deepEqual(plain(patches.at(-1)), [["n1", { topic: "" }]]);
  assert.equal(toasts.at(-1).msg, "已交回 AI 判斷主題");
  assert.equal(L.topicOf(L.byId("n1")), "company");
});

test("多選時拖勾著的一則，勾著的新聞一起換主題；PDF 跳過，復原一起復原", () => {
  const { L, node, listeners, toasts, patches } = setup();
  L.items = [news("n1", { topic_ai: "markets" }), news("n2", { topic: "policy", topic_ai: "macro" }), paper("p1"), news("n3", { topic_ai: "macro" })];
  L.picking = true;
  L.picked = new Set(["n1", "n2", "p1"]);
  drag(listeners, node("#side"), "n2", "topic:deals");
  assert.deepEqual(plain(patches.at(-1)), [["n1", { topic: "deals" }], ["n2", { topic: "deals" }]]);
  assert.equal(toasts.at(-1).msg, "已把 2 則移到「併購與資金」");
  assert.equal(L.byId("n3").topic, undefined);
  toasts.at(-1).action.fn();
  assert.deepEqual(plain(patches.at(-1)), [["n1", { topic: "" }], ["n2", { topic: "policy" }]]);
});
