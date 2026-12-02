/* Ticket 131：沒有 PDF 的文章（新聞）在閱讀頁用文章的說法：論文筆記 → 文章筆記、第 N 頁 → 第 N 段。 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function load(kind) {
  const PR = {
    t: (s, v) => (v ? s.replace(/\{(\w+)\}/g, (m, k) => v[k]) : s),
    ls: { get: (k, d) => d, set() {} },
    state: { paper: { meta: { kind } } },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/common/features.js"), "utf8"), { window: { PR }, PR, localStorage: { getItem: () => null, setItem() {} } });
  return PR;
}

test("an article without a PDF gets article wording; a PDF paper keeps paper wording", () => {
  const news = load("text");
  assert.equal(news.art("论文笔记", "文章筆記"), "文章筆記");
  assert.equal(news.pageLabel(6), "第 6 段");
  const paper = load(undefined);
  assert.equal(paper.art("论文笔记", "文章筆記"), "论文笔记");
  assert.equal(paper.pageLabel(6), "第 6 页");
});

test("the reader's paper-only phrases go through PR.art (no bare paper wording left)", () => {
  const dir = path.join(__dirname, "../easyread/web/js/reader");
  const bare = [];
  for (const f of ["anchor.js", "notespanel.js", "paper-note-editor.js", "notehelp.js", "render.js", "chat.js", "progress.js"]) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    for (const m of src.matchAll(/PR\.t\("(论文笔记|論文筆記|论文开头|論文開頭|全文 \{n\} 页|第 \{page\} 页)"/g)) {
      const before = src.slice(Math.max(0, m.index - 8), m.index);
      if (!before.includes("PR.art(") && !src.slice(m.index - 60, m.index).includes("pageLabel")) bare.push(f + ": " + m[1]);
    }
  }
  assert.deepEqual(bare, []);
  const chat = fs.readFileSync(path.join(dir, "chat.js"), "utf8");
  assert.match(chat, /const sug = article\(\)/);  // 新聞的建議問題
});
