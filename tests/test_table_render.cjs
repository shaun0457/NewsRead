const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function render(blocks, tweak) {
  const paperEl = { innerHTML: "" };
  const bodyClass = new Set();
  const PR = {
    art: (paperText, articleText) => (PR.noPdf && PR.noPdf() ? articleText : paperText),  // features.js 的 PR.art（ticket 131）
    pageLabel: (page) => (PR.noPdf && PR.noPdf() ? PR.t("第 {n} 段", { n: page }) : PR.t("第 {page} 页", { page })),
    feature: () => true, noPdf: () => false,  // 有 PDF 的論文（features.js 不在這個測試裡載入）
    t: (s, v) => v ? s.replace(/\{(\w+)\}/g, (m, k) => v[k]) : s,
    icon: () => "",
    titleOf: (m) => m.title_en || "",
    state: {
      paper: { meta: { title_en: "Table test", pages: [{ n: 1, img: "pages/page-001.webp" }] }, translation: { done_pages: [1] }, blocks },
      reader: { edits: {} },
      discussion: { entries: [] },
      layout: {},
      item: {},
      job: {},
    },
    $: (sel) => sel === "#paper" ? paperEl : null,
    $$: () => [],
    esc: (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    md: (s) => String(s == null ? "" : s),
    plain: (s) => String(s == null ? "" : s),
    textFor: (key) => {
      const [id, field] = String(key).split("#");
      const b = blocks.find(x => x.id === id) || {};
      return field === "caption" ? (b.caption_zh || b.caption_en || "") : (b.zh || b.en || "");
    },
    agentText: (key) => PR.textFor(key),
    editOf: () => null,
    isEnKey: () => false,
    hasZh: (b) => !!(b && (b.zh || b.caption_zh)),
    blockKeys: (b) => b.type === "table" || b.type === "figure" ? [b.id + "#caption"] : [b.id],
    imageUrl: (rel) => rel,
    canAsk: () => false,
    store: { mode: "file" },
    usageShort: () => "",
    emit() {},
    on() {},
    fitWide() {},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/common/markup.js"), "utf8"), { window: { PR } });
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/render.js"), "utf8"), {
    window: { PR },
    document: {
      documentElement: { dataset: {} },
      body: { classList: { toggle() {} } },
      getElementById: () => null,
      createElement: () => ({ innerHTML: "", firstChild: null, classList: { contains: () => false, add() {} }, querySelector: () => null }),
    },
    console,
  });
  if (tweak) tweak(PR);
  PR.renderPaper();
  return paperEl.innerHTML;
}

test("tables keep their caption and become clickable original-page placeholders", () => {
  const html = render([
    { id: "tab1", type: "table", page: 1, head: ["Method", "Score"], rows: [["A", "0.8"]], caption_zh: "表 1：結果" },
    { id: "p1", type: "para", page: 1, zh: "AFTER_TABLE" },
  ]);
  assert.match(html, /class="fig-placeholder table-placeholder" data-t="page"/);
  assert.match(html, /表格保留於原文/);
  assert.match(html, /表格位於原文第 1 頁（點擊查看）/);
  assert.match(html, /表 1<\/span>：結果/);
  assert.doesNotMatch(html, /<table class="tbl"|Method|Score|0\.8/);
  assert.match(html, /AFTER_TABLE/);
});

test("one malformed block does not blank the rest of the reader", () => {
  const html = render([
    { id: "bad", type: "list", page: 1, items: "not-an-array" },
    { id: "p1", type: "para", page: 1, zh: "AFTER_MALFORMED_BLOCK" },
  ]);
  assert.match(html, /AFTER_MALFORMED_BLOCK/);
  assert.match(html, /bad/);
});


test("a news article counts paragraphs, whole or partly translated", () => {
  const blocks = [{ id: "p1", type: "para", page: 1, en: "Chips rallied.", zh: "晶片股上漲。" }];
  const news = (PR) => { PR.noPdf = () => true; };  // 新聞沒有 PDF（ticket 131）
  assert.match(render(blocks, news), /全文 1 段/);
  const partial = render(blocks, (PR) => {
    news(PR);
    PR.state.paper.meta.pages = [{ n: 1 }, { n: 2 }, { n: 3 }];
  });
  assert.match(partial, /已譯 1 \/ 3 段/);
  assert.doesNotMatch(partial, /页/);
});
