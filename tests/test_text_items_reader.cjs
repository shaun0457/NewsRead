// 沒有 PDF 的資料（ticket 08）：閱讀器關掉原頁面板，PDF 照舊。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function load(kind, features) {
  const PR = {
    ls: { get: (key) => (key === "easyread-ui" ? { features: features || {} } : {}), set() {} },
    t: (s) => s, emit() {}, on() {},
    state: { paper: { meta: kind ? { kind } : {} } },
  };
  const code = fs.readFileSync(path.join(__dirname, "../easyread/web/js/common/features.js"), "utf8");
  vm.runInNewContext(code, { window: { PR }, Object, Set, document: { addEventListener() {} } });
  return PR;
}

test("a text item has no original-page panel", () => {
  const PR = load("text");
  assert.equal(PR.noPdf(), true);
  assert.equal(PR.feature("pages"), false);
  assert.equal(PR.feature("chat"), true);  // 其他功能照舊
  assert.equal(PR.feature("edit"), true);
});

test("a PDF keeps the panel and the user's switch still applies", () => {
  assert.equal(load(undefined).feature("pages"), true);
  assert.equal(load("pdf").feature("pages"), true);
  assert.equal(load(undefined, { pages: false }).feature("pages"), false);
  assert.equal(load("text", { pages: true }).feature("pages"), false);
});

test("pages outside the reader (no paper loaded) are not treated as text", () => {
  const PR = load(undefined);
  PR.state = undefined;
  assert.equal(PR.noPdf(), false);
  assert.equal(PR.feature("pages"), true);
});

test("the About panel counts paragraphs for news and pages for PDFs (ticket 165)", () => {
  const T = (s, v = {}) => s.replace(/\{(\w+)\}/g, (m, k) => v[k] ?? m);
  const news = load("text"); news.t = T;
  const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));  // vm 裡建的物件原型不同
  const pages = (n) => Array.from({ length: n }, (_, i) => ({ n: i + 1 }));
  const all = (n) => pages(n).map((p) => p.n);
  // 匯入的新聞：每段都在 done_pages，還沒翻的在 en_pages
  same(news.progressAbout({ kind: "text", pages: pages(22) }, { done_pages: all(22), en_pages: [3, 4, 5, 6, 7, 8] }),
                   { title: "翻譯進度", line: "共 22 段，16 段翻好了，6 段還是原文。" });
  same(news.progressAbout({ kind: "text", pages: pages(22) }, { done_pages: all(22), en_pages: [] }),
                   { title: "譯文", line: "共 22 段，都翻好了。" });
  same(news.progressAbout({ kind: "text", pages: pages(5), same_language: true }, { done_pages: all(5), en_pages: [] }),
                   { title: "原文", line: "共 5 段，原文就是中文，不用翻譯。" });
  same(news.progressAbout(undefined, undefined), { title: "譯文", line: "共 0 段，都翻好了。" });
  const pdf = load("pdf"); pdf.t = T;
  same(pdf.progressAbout({ pages: pages(10) }, { done_pages: all(8), en_pages: [9, 10] }),
                   { title: "英文原文", line: "8 / 10 页，其中 2 页没有翻译。" });
  same(pdf.progressAbout({ pages: pages(10) }, { done_pages: all(10) }), { title: "译文", line: "10 / 10 页。" });
});

test("the About panel wording switches for news (ticket 165)", () => {
  const src = fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/panels.js"), "utf8");
  const about = src.slice(src.indexOf("function aboutHtml"), src.indexOf("PR.$(\"#drawer\").addEventListener(\"keydown\""));
  assert.match(about, /PR\.progressAbout\(m, tr\)/);
  assert.match(about, /PR\.art\(PR\.t\("你改的译文、笔记、划线写进论文目录[^"]*"\),\s*PR\.t\("你改的譯文、筆記、劃線寫進這則文章目錄/);
  assert.match(about, /PR\.art\(PR\.t\("点一下段落，上方出现操作条：笔记、提问、问 AI、原文、改译文、原页。[^"]*"\),\s*PR\.t\("點一下段落，上方出現操作條：筆記、提問、問 AI、原文、改譯文。右鍵/);
  assert.doesNotMatch(about, /页，其中 \{en\} 页没有翻译/);  // 頁數的說法只留在 progressAbout 的 PDF 分支
});
