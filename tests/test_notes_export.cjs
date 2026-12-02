const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const source = fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/notespanel.js"), "utf8");
const exportSource = fs.readFileSync(path.join(__dirname, "../easyread/web/js/reader/export.js"), "utf8");

function loadReader({ notes, blocks, entries = [] }) {
  const noopNode = { addEventListener() {}, classList: { add() {}, remove() {} }, contains() { return false; } };
  const PR = {
    art: (paperText, articleText) => (PR.noPdf && PR.noPdf() ? articleText : paperText),  // features.js 的 PR.art（ticket 131）
    pageLabel: (page) => (PR.noPdf && PR.noPdf() ? PR.t("第 {n} 段", { n: page }) : PR.t("第 {page} 页", { page })),
    state: { paper: { meta: {}, blocks }, reader: { notes }, discussion: { entries } },
    ls: { get: (_key, fallback) => fallback, set() {} },
    $: () => noopNode,
    $$: () => [],
    on() {},
    t: (text, values) => values ? text.replace(/\{(\w+)\}/g, (_match, key) => values[key]) : text,
    myNotes: () => Object.values(notes).filter((note) => !note.deleted),
    anchorOfEntry: (entry) => entry.anchor || "head",
    order: {},
    blockById: Object.fromEntries(blocks.map((block) => [block.id, block])),
    editOf: () => null,
    plain: (text) => text || "",
    textFor: (id) => PR.blockById[id]?.zh || "",
    esc: (text) => String(text || ""),
    mdBlocks: (text) => text,
    HL_COLORS: [["yellow", "黃"], ["green", "綠"], ["blue", "藍"], ["pink", "紅"]],
    debounce: (fn) => { fn.flush = fn; fn.cancel = () => {}; return fn; },
  };
  vm.runInNewContext(source, { window: { PR, addEventListener() {} }, document: { addEventListener() {}, querySelector() { return noopNode; }, querySelectorAll() { return []; } }, location: { search: "" }, URLSearchParams });
  return PR;
}

test("export includes Chinese quote for accepted smart highlights and legacy English highlights", () => {
  const blocks = [{
    id: "p1", type: "para", en: "We propose a method. It is fast.", zh: "我們提出一個方法。它很快。",
    sents: [[20, 9], [34, 15]],
  }];
  const PR = loadReader({ blocks, notes: {
    smart: { id: "smart", anchor: "p1", key: "p1", quote: "我們提出一個方法。", side: "zh", kind: "highlight", body: "提出可介接不同前端的解碼器。", ai_generated: true },
    legacy: { id: "legacy", anchor: "p1", key: "p1", quote: "It is fast.", kind: "highlight" },
  } });
  const markdown = PR.notesMarkdown({ paper: false, note: false, highlight: true, question: false, ai: false, chat: false, quote: true }, [], { order: ["highlight"], chat: [] });
  assert.match(markdown, /「我們提出一個方法。」/);
  assert.match(markdown, /「它很快。」/);
  assert.match(markdown, /引用（中文譯文）/);
  assert.match(markdown, /我的注記：\*\* 提出可介接不同前端的解碼器/);
});

test("page-side AI explanations do not gain a quote from the export checkbox", () => {
  const PR = loadReader({ blocks: [{ id: "p1", type: "para", en: "Original", zh: "譯文" }], notes: {}, entries: [
    { id: "answer", anchor: "p1", quote: "原文", body: "說明", kind: "reply" },
  ] });
  const markdown = PR.notesMarkdown({ paper: false, note: false, highlight: false, question: false, ai: true, chat: false, quote: true }, [], { order: ["ai"], chat: [] });
  assert.ok(!markdown.includes("「原文」"));
  assert.match(markdown, /說明/);
});

function loadExporter({ configured = false, selectedPath = "C:\\Vault", desktop = true, ink = {} } = {}) {
  const requests = [];
  const fields = [{ dataset: { exp: "paper" }, checked: true }];
  const dialogContent = {};
  const dialog = {
    closed: false,
    classList: { add() {}, remove() { dialog.closed = true; } },
    addEventListener(_event, handler) { dialog.click = handler; },
    querySelector() { return dialogContent; },
  };
  const button = {
    disabled: false,
    innerHTML: "匯出至 Obsidian Vault",
    hasAttribute(name) { return name === "data-exp-vault"; },
  };
  const PR = {
    art: (paperText, articleText) => (PR.noPdf && PR.noPdf() ? articleText : paperText),  // features.js 的 PR.art（ticket 131）
    pageLabel: (page) => (PR.noPdf && PR.noPdf() ? PR.t("第 {n} 段", { n: page }) : PR.t("第 {page} 页", { page })),
    state: { paper: { meta: { title_en: "Paper" }, blocks: [] }, reader: { paper_note: { body: "note" }, notes: {}, ink }, discussion: { entries: [] } },
    ls: { get: (_key, fallback) => fallback, set() {} },
    $: () => dialog,
    $$: () => fields,
    t: (text, values) => values ? text.replace(/\{(\w+)\}/g, (_match, key) => values[key]) : text,
    api: async (path, options = {}) => {
      requests.push({ path, options });
      if (path === "/api/reader/vault" && options.method !== "POST") return { configured };
      if (path === "/api/library/pick-folder") return { path: selectedPath };
      return {};
    },
    notesMarkdown: () => "# Notes",
    pid: "paper-id",
    toast() {},
  };
  const window = { PR, ...(desktop ? { easyreadDesktop: { pickFolder: async () => selectedPath } } : {}) };
  vm.runInNewContext(exportSource, { window });
  return {
    PR,
    requests,
    button,
    dialog,
    click: () => dialog.click({ target: { closest: (selector) => selector === "[data-exp-vault]" ? button : null } }),
  };
}

test("Obsidian note export prompts for a vault, saves it, then exports", async () => {
  const app = loadExporter();
  await app.click();
  assert.deepEqual(app.requests.map((request) => (request.options.method || "GET") + " " + request.path), [
    "GET /api/reader/vault", "POST /api/reader/vault", "POST /api/reader/export/obsidian",
  ]);
  assert.equal(app.requests[1].options.body.vault, "C:\\Vault");
  assert.equal(app.dialog.closed, true);
});

test("canceling vault selection keeps the export dialog usable", async () => {
  const app = loadExporter({ selectedPath: null });
  await app.click();
  assert.deepEqual(app.requests.map((request) => (request.options.method || "GET") + " " + request.path), ["GET /api/reader/vault"]);
  assert.equal(app.button.disabled, false);
  assert.equal(app.button.innerHTML, "匯出至 Obsidian Vault");
  assert.equal(app.dialog.closed, false);
});

test("browser note export uses the server folder picker", async () => {
  const app = loadExporter({ desktop: false });
  await app.click();
  assert.deepEqual(app.requests.map((request) => (request.options.method || "GET") + " " + request.path), [
    "GET /api/reader/vault", "POST /api/library/pick-folder", "POST /api/reader/vault", "POST /api/reader/export/obsidian",
  ]);
});

test("configured vault exports without prompting for another folder", async () => {
  const app = loadExporter({ configured: true });
  await app.click();
  assert.deepEqual(app.requests.map((request) => (request.options.method || "GET") + " " + request.path), [
    "GET /api/reader/vault", "POST /api/reader/export/obsidian",
  ]);
});

test("Obsidian export warns about handwritten strokes but excludes deleted strokes from the count", async () => {
  const app = loadExporter({ configured: true, ink: {
    one: { id: "one" }, two: { id: "two" }, gone: { id: "gone", deleted: true },
  } });
  await app.click();
  const docs = app.requests.find(request => request.path === "/api/reader/export/obsidian").options.body.documents;
  assert.ok(docs.every(doc => doc.body.includes("本次匯出未包含 2 筆手寫註記。")));
});

test("a news article exports its note under an article-note heading", async () => {
  const app = loadExporter({ configured: true });
  app.PR.noPdf = () => true;  // 新聞沒有 PDF（ticket 131）
  await app.click();
  const sent = app.requests.find((request) => request.path === "/api/reader/export/obsidian").options.body.documents;
  const analysis = sent.find((doc) => doc.kind === "analysis");
  assert.match(analysis.body, /## 文章筆記/);
  assert.doesNotMatch(analysis.body, /論文筆記/);
});
