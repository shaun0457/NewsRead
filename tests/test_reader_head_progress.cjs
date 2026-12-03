// Ticket 167：閱讀頁標題下的翻譯進度，新聞算段；原文本來就是中文的標「原文」。PDF 照舊算頁。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function scope(meta, translation) {
  const box = { outerHTML: "" };
  const news = meta.kind === "text";
  const PR = {
    state: { reader: { edits: {} }, paper: { meta, translation, blocks: [] } },
    on() {}, emit() {}, icon: () => "", esc: String, md: String, canAsk: () => false, targetName: () => "",
    t: (s, v = {}) => s.replace(/\{(\w+)\}/g, (m, k) => v[k] ?? m),
    noPdf: () => news, art: (paper, article) => (news ? article : paper),
    imageUrl: String, hashText: String, $: (sel) => (sel === "#b-head" ? box : null),
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/render.js"), "utf8"), { window: { PR }, document: {} });
  PR.renderPaperHead();
  return (box.outerHTML.match(/<p class="scope">(.*?)<\/p>/) || [])[1];
}
const pages = (n) => Array.from({ length: n }, (_, i) => ({ n: i + 1 }));
const all = (n) => pages(n).map((p) => p.n);

test("news shows its translation progress in paragraphs", () => {
  // 匯入的新聞：每段都在 done_pages，還沒翻的在 en_pages
  assert.equal(scope({ kind: "text", title_en: "T", pages: pages(22) }, { done_pages: all(22), en_pages: [1, 2, 3, 4, 5, 6] }),
               "<b>英文原文</b>　其中 16 段已譯，6 段沒有翻譯");
  assert.equal(scope({ kind: "text", title_en: "T", pages: pages(22) }, { done_pages: all(22), en_pages: all(22) }),
               "<b>英文原文</b>　22 段沒有翻譯");
  assert.equal(scope({ kind: "text", title_en: "T", pages: pages(22) }, { done_pages: all(22), en_pages: [] }), "<b>译文</b>　全文 22 段");
});

test("a Chinese original is labelled as the original, not a translation", () => {
  assert.equal(scope({ kind: "text", title_en: "T", pages: pages(5), same_language: true }, { done_pages: all(5), en_pages: [] }),
               "<b>原文</b>　全文 5 段");
});

test("PDFs keep the page wording", () => {
  assert.equal(scope({ title_en: "T", pages: pages(10) }, { done_pages: all(10), en_pages: [9, 10] }), "<b>英文原文</b>　其中 8 页已译，2 页没有翻译");
  assert.equal(scope({ title_en: "T", pages: pages(10), same_language: true }, { done_pages: all(10), en_pages: [] }), "<b>译文</b>　全文 10 页");
});
