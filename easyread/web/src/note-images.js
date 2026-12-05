const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_NOTE_BYTES = 4 * 1024 * 1024;

const byteLength = text => new TextEncoder().encode(text).length;

function readDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Invalid image data'));
    };
    reader.onerror = () => reject(reader.error || new Error('Image read failed'));
    reader.onabort = () => reject(new Error('Image read aborted'));
    reader.readAsDataURL(file);
  });
}

export async function insertNoteImages(editor, files, position = editor.state.selection.from) {
  const PR = window.PR;
  const images = Array.from(files).filter(file => file.type.startsWith('image/'));
  if (!images.length || editor.isDestroyed) return false;

  const reject = message => {
    PR.toast(message);
    return false;
  };
  const noteLimit = () => reject(PR.t('插入图片后笔记不能超过 4 MiB，请减少图片或压缩后重试'));
  if (images.some(file => file.size > MAX_IMAGE_BYTES)) {
    return reject(PR.t('笔记图片每张不能超过 2 MiB，请压缩后重试'));
  }
  const estimate = images.reduce((total, file) =>
    total + Math.ceil(file.size / 3) * 4 + byteLength(file.name || '') + 128, 0);
  if (byteLength(editor.getMarkdown()) + estimate > MAX_NOTE_BYTES) return noteLimit();

  let insertionPoint = position;
  const trackPosition = ({ transaction }) => {
    insertionPoint = transaction.mapping.map(insertionPoint, 1);
  };
  editor.on('transaction', trackPosition);
  try {
    const nodes = [];
    for (const file of images) {
      const src = await readDataUrl(file);
      if (editor.isDestroyed) return false;
      nodes.push({ type: 'image', attrs: { src, alt: file.name || PR.t('图片') } });
    }
    const bytes = nodes.reduce((total, { attrs }) =>
      total + byteLength(attrs.src) + byteLength(attrs.alt) * 2 + 16, 0);
    if (byteLength(editor.getMarkdown()) + bytes > MAX_NOTE_BYTES) return noteLimit();

    insertionPoint = Math.max(0, Math.min(insertionPoint, editor.state.doc.content.size));
    return editor.chain().focus().insertContentAt(insertionPoint, nodes).run();
  } catch {
    if (!editor.isDestroyed) PR.toast(PR.t('读取笔记图片失败，请重新选择图片'));
    return false;
  } finally {
    editor.off('transaction', trackPosition);
  }
}
