// 原文本來就是繁體中文的新聞：原文 / 譯文 / 雙語沒有分別，閱讀頁只顯示一份、不給切換（ticket 171）
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const web = path.join(__dirname, "..", "easyread", "web");
const src = (rel) => fs.readFileSync(path.join(web, rel), "utf8");

function classList() {
  const set = new Set();
  return { set, toggle: (c, on) => (on ? set.add(c) : set.delete(c)), add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c) };
}

function load(meta, prefs) {
  const body = { classList: classList(), append() {} };
  const PR = {
    state: { paper: { meta, blocks: [], translation: {} } },
    prefs: Object.assign({ mode: "zh", lead: "translation", biOrder: "translation" }, prefs),
    t: (s) => s, esc: (s) => s, targetName: () => "中文", icon: () => "",
    el: () => ({ classList: classList(), innerHTML: "", style: {}, addEventListener() {} }),
    $: () => null, $$: () => [], on() {},
  };
  const context = { window: { PR }, document: { body, addEventListener() {} }, innerWidth: 1280 };
  vm.runInNewContext(src("js/reader/reading-language.js"), context);
  return { PR, body };
}

test("a Traditional-Chinese original shows one copy whatever the saved view is", () => {
  for (const prefs of [{ mode: "bi" }, { lead: "original" }, { mode: "bi", biOrder: "original" }]) {
    const { PR, body } = load({ same_language: true }, prefs);
    assert.strictEqual(PR.sameText(), true);
    assert.strictEqual(PR.readingView(), "translation", JSON.stringify(prefs));
    assert.strictEqual(PR.originalFirst(), false, JSON.stringify(prefs));
    PR.applyReadingLanguage();
    assert.ok(body.classList.contains("same-text"));
    assert.ok(!body.classList.contains("original-first"));
  }
});

test("a Simplified original converted to Traditional keeps the toggle", () => {
  const { PR, body } = load({ same_language: true, hant_converted: "opencc" }, { mode: "bi", biOrder: "original" });
  assert.strictEqual(PR.sameText(), false);
  assert.strictEqual(PR.readingView(), "both");
  assert.strictEqual(PR.originalFirst(), true);
  PR.applyReadingLanguage();
  assert.ok(!body.classList.contains("same-text"));
});

test("translated news and PDFs keep the toggle", () => {
  for (const meta of [{}, { kind: "text" }, { same_language: false }]) {
    const { PR } = load(meta, { mode: "bi" });
    assert.strictEqual(PR.sameText(), false);
    assert.strictEqual(PR.readingView(), "both");
  }
});

test("the bilingual shortcut does nothing for a Traditional-Chinese original", () => {
  const calls = [];
  const PR = { prefs: { mode: "zh" }, setPref: (k, v) => calls.push([k, v]), sameText: () => true, blockAction: () => false };
  vm.runInNewContext(src("js/reader/keys.js"), { window: { PR } });
  PR.runAction("mode");
  assert.deepStrictEqual(calls, []);
  PR.sameText = () => false;
  PR.runAction("mode");
  assert.deepStrictEqual(calls, [["mode", "bi"]]);
});

test("the toggle, the original copy and the paragraph 原文 action are hidden", () => {
  const css = src("css/reading-language.css");
  assert.match(css, /body\.same-text \.view-seg, body\.same-text #settings \.view-row-narrow \{ display: none !important; \}/);
  assert.match(css, /body\.same-text #paper \.en \{ display: none !important; \}/);
  assert.match(src("js/reader/actions.js"), /const hasEn = !PR\.sameText\(\) && PR\.hasZh\(b\)/);
});

// 搜尋（find.js）：同字的新聞不搜藏起來的原文那一份，跳結果也不會偷切成雙語、改掉存下的偏好
function loadFind(sameText) {
  const stub = () => ({ textContent: "", disabled: false, value: "", focus() {}, select() {}, blur() {} });
  const parts = { input: stub(), ".find-count": stub(), "[data-prev]": stub(), "[data-next]": stub(), "[data-close]": stub() };
  const panel = { hidden: true, innerHTML: "", querySelector: (s) => parts[s], contains: () => true };
  const text = (data, cls) => ({ data, length: data.length, cls, parentElement: { closest: (sel) => sel.split(",").some((s) => s.trim() === cls) } });
  const block = { id: "b1", texts: [text("台積電漲停", ".zh"), text("台積電漲停", ".en")] };
  const calls = [];
  const PR = {
    t: (s) => s, el: () => panel, on() {}, $$: (sel) => (sel.includes(".flash") ? [] : [block]),
    jumpTo: () => {}, readingView: () => "translation", setView: (v) => calls.push(v), sameText: () => sameText,
  };
  const document = {
    body: { append() {} }, addEventListener() {}, activeElement: null, querySelector: () => null,
    createTreeWalker: (root, what, filter) => {
      const list = root.texts.filter((n) => filter.acceptNode(n) === 1);
      let i = 0;
      return { nextNode: () => list[i++] || null };
    },
    createRange: () => {
      let start = null;
      return { setStart(n) { start = n; }, setEnd() {}, getClientRects: () => (start.cls === ".en" ? [] : [{}]) };
    },
  };
  vm.runInNewContext(src("js/reader/find.js"), { window: { PR }, document, NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 } });
  return { parts, calls };
}

test("find skips the hidden original copy and never switches to bilingual for a Traditional-Chinese original", () => {
  const { parts, calls } = loadFind(true);
  parts.input.value = "台積電";
  parts.input.oninput();
  assert.strictEqual(parts[".find-count"].textContent, "1 / 1");
  parts["[data-next]"].onclick();
  assert.deepStrictEqual(calls, []);
});

test("find still searches the original copy and shows it for translated news", () => {
  const { parts, calls } = loadFind(false);
  parts.input.value = "台積電";
  parts.input.oninput();
  assert.strictEqual(parts[".find-count"].textContent, "1 / 2");
  parts["[data-next]"].onclick();
  assert.deepStrictEqual(calls, ["both"]);
});

// 段落右鍵選單：同字的新聞沒有「英文原文」，複製那一份叫「複製原文」（ticket 177）
function blockMenuLabels(sameText) {
  const listeners = {};
  const el = () => ({ classList: { add() {}, remove() {}, toggle() {}, contains: () => false } });
  let shown = null;
  const PR = {
    state: { paper: { meta: {} } },
    prefs: { mode: "zh" },
    blockById: { b1: { id: "b1", en: "原文那一段" } },
    blockKeys: () => ["b1"], hasZh: () => true, sameText: () => sameText, originalFirst: () => false,
    canChat: () => false, canAsk: () => false, feature: () => true, keyOf: () => "", editOf: () => null,
    t: (s) => s, esc: (s) => s, icon: () => "", throttle: (f) => f,
    $: () => null, $$: () => [], on() {}, menu: (where, items) => { shown = items; },
  };
  const document = {
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
    getElementById: () => el(),
  };
  vm.runInNewContext(src("js/reader/actions.js"), { window: { PR, addEventListener() {} }, document, getSelection: () => ({ toString: () => "" }) });
  const blk = { dataset: { id: "b1" } };
  const target = { closest: (sel) => (sel === "#paper .blk" ? blk : null) };
  listeners.contextmenu.forEach((fn) => fn({ target, clientX: 0, clientY: 0, preventDefault() {} }));
  return shown.filter((x) => x !== "-").map((x) => x.label);
}

test("the paragraph menu offers 复制原文, not 复制英文原文, on a Traditional-Chinese original", () => {
  const same = blockMenuLabels(true);
  assert.ok(same.includes("复制原文"), JSON.stringify(same));
  assert.ok(!same.includes("复制英文原文"), JSON.stringify(same));
  const other = blockMenuLabels(false);
  assert.ok(other.includes("复制英文原文"), JSON.stringify(other));
  assert.ok(!other.includes("复制原文"), JSON.stringify(other));
});
