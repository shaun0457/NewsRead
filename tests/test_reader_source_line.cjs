// Ticket 147：閱讀頁標題（render.js headHtml）真的接上來源行，而且 reader.html 先載 ingest.js 再載 render.js。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function head(meta, sourceLineHtml) {
  const box = { outerHTML: "" };
  const PR = {
    state: { reader: { edits: {} }, paper: { meta, translation: {}, blocks: [] } },
    on() {}, emit() {}, icon: () => "", esc: String, md: String, t: (s) => s, art: (a) => a, canAsk: () => false, targetName: () => "",
    imageUrl: String, hashText: String, $: (sel) => (sel === "#b-head" ? box : null), sourceLineHtml,
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/render.js"), "utf8"), { window: { PR }, document: {} });
  PR.renderPaperHead();
  return box.outerHTML;
}

test("the reader title header includes the news source line under the title", () => {
  const seen = [];
  const html = head({ title_en: "標題", publisher: "範例通訊社", time_source: "metadata" }, (m) => { seen.push(m.publisher); return '<p class="src-line">LINE</p>'; });
  assert.deepEqual(seen, ["範例通訊社"]);
  assert.match(html, /<\/h1>(<p class="title-en"[^]*?<\/p>)?<p class="src-line">LINE<\/p>/);
});

test("reader.html loads ingest.js (which defines the source line) before render.js", () => {
  const html = fs.readFileSync(path.join(__dirname, "../easyread/web/reader.html"), "utf8");
  const ingest = html.indexOf('src="/web/js/common/ingest.js"');
  const render = html.indexOf('src="/web/js/reader/render.js"');
  assert.ok(ingest > 0 && render > ingest, "ingest.js must come before render.js");
});
