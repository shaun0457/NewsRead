const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

async function setup({ markdown = "", size = 10 } = {}) {
  const source = await fs.readFile(path.join(__dirname, "../easyread/web/src/note-images.js"), "utf8");
  const notices = [], reads = [], inserts = [];
  let listener, reader;
  const PR = { t: (text) => text, toast: (text) => notices.push(text) };
  class FileReader {
    readAsDataURL(file) { reads.push(file); reader = this; }
  }
  const insertNoteImages = vm.runInNewContext(
    source.replace("export async function insertNoteImages", "async function insertNoteImages")
      + "\ninsertNoteImages;",
    { window: { PR }, FileReader, TextEncoder },
  );
  const editor = {
    state: { selection: { from: 3 }, doc: { content: { size } } },
    getMarkdown: () => markdown,
    on(event, handler) { assert.equal(event, "transaction"); listener = handler; },
    off(event, handler) { assert.equal(event, "transaction"); assert.equal(listener, handler); listener = undefined; },
    chain() { return this; },
    focus() { return this; },
    insertContentAt(position, nodes) { inserts.push([position, JSON.parse(JSON.stringify(nodes))]); return this; },
    run() { return true; },
  };
  return {
    insertNoteImages, editor, notices, reads, inserts,
    move: (distance) => listener({ transaction: { mapping: { map: (offset) => offset + distance } } }),
    load: (result) => { reader.result = result; reader.onload(); },
    abort: () => reader.onabort(),
    listening: () => Boolean(listener),
  };
}

test("note images keep the insertion point mapped while the file is read", async () => {
  const app = await setup();
  const file = { type: "image/png", name: "sample.png", size: 2 };
  const insertion = app.insertNoteImages(app.editor, [{ type: "text/plain" }, file], 5);
  assert.deepEqual(app.reads, [file]);
  app.move(2);
  app.load("data:image/png;base64,AAA=");
  assert.equal(await insertion, true);
  assert.deepEqual(app.inserts, [[7, [{ type: "image", attrs: { src: "data:image/png;base64,AAA=", alt: "sample.png" } }]]]);
  assert.equal(app.listening(), false);
});

test("oversized images and a full note are rejected before reading", async () => {
  const app = await setup({ markdown: "界".repeat(1398100) });
  assert.equal(await app.insertNoteImages(app.editor, [{ type: "image/png", size: 2 * 1024 * 1024 + 1 }]), false);
  assert.equal(await app.insertNoteImages(app.editor, [{ type: "image/png", size: 1 }]), false);
  assert.equal(app.reads.length, 0);
  assert.match(app.notices[0], /2 MiB/);
  assert.match(app.notices[1], /4 MiB/);
});

test("failed image reads leave the note unchanged and remove the transaction listener", async () => {
  const app = await setup();
  const insertion = app.insertNoteImages(app.editor, [{ type: "image/png", size: 2 }]);
  assert.equal(app.listening(), true);
  app.abort();
  assert.equal(await insertion, false);
  assert.equal(app.listening(), false);
  assert.equal(app.inserts.length, 0);
  assert.equal(app.notices.length, 1);
});
