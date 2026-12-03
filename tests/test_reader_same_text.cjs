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
