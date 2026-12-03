/* 功能开关和快捷键（文献库页、阅读页、设置共用）。
   存在本机 prefs.json：ui.features（哪些功能开着）、ui.keys_on（快捷键总开关）、keys（改过的键位）。
   浏览器 localStorage 里留一份缓存，打开页面时先用缓存，服务端的到了再以服务端为准。 */
(function (PR) {
  "use strict";

  /* 阅读页排版的默认值（Aa 面板和设置 → 阅读共用；主题单独存） */
  PR.TYPE_DEFAULTS = { fs: 21, measure: 35, lh: 1.9, font: "serif", margin: true };  // 只管排版；显示方式（mode / lead）不在这里，恢复默认不碰它

  /* [id, 名字, 默认开关, 说明] */
  PR.FEATURES = [
    ["chat", PR.t("问 AI"), true, PR.t("阅读页右侧边读边问；段落操作条、选中文字、笔记卡片上的“问 AI”")],
    ["edit", PR.t("改译文"), true, PR.t("段落操作条里的“改译文”（也可以双击段落）")],
    ["en", PR.t("展开英文原文"), true, PR.t("段落操作条里的“原文”")],
    ["pages", PR.t("原页面板"), true, PR.t("右上角“原页”，对照 PDF 原页")],
    ["retranslate", PR.t("让模型重译一段"), false, PR.t("会花 token，容易误点，默认关；开了之后在段落的“⋯”菜单里")],
    ["autohide_tabs", PR.t("自动隐藏多标签页"), false, PR.t("移出标签列时自动收合，鼠标移至顶部边缘时滑出，提供更开阔的阅读视野")],
  ];
  /* [id, 名字, 默认键, 分组, 依赖的功能] */
  PR.KEY_ACTIONS = [
    ["research", PR.t("心智圖"), "r", PR.t("面板")],
    ["inkToggle", PR.t("切換手寫"), "w", PR.t("手寫工具")], ["inkEraser", PR.t("切換橡皮擦"), "x", PR.t("手寫工具")],
    ["next", PR.t("下一段"), "j", PR.t("阅读")], ["prev", PR.t("上一段"), "k", PR.t("阅读")],
    ["mode", PR.t("单语 / 双语"), "b", PR.t("阅读")], ["toc", PR.t("目录"), "t", PR.t("阅读")],
    ["fontUp", PR.t("字号变大"), "=", PR.t("阅读")], ["fontDown", PR.t("字号变小"), "-", PR.t("阅读")], ["fontReset", PR.t("恢复默认字号"), "0", PR.t("阅读")],
    ["notes", PR.t("笔记面板"), "m", PR.t("面板")], ["chat", PR.t("问 AI（带当前段）"), "a", PR.t("面板"), "chat"],
    ["pages", PR.t("原页面板"), "o", PR.t("面板"), "pages"], ["pagePrev", PR.t("原页上一页"), "[", PR.t("面板"), "pages"], ["pageNext", PR.t("原页下一页"), "]", PR.t("面板"), "pages"],
    ["note", PR.t("给当前段写笔记"), "n", PR.t("当前段")], ["question", PR.t("给当前段提问"), "q", PR.t("当前段")],
    ["en", PR.t("展开这段英文"), "y", PR.t("当前段"), "en"], ["edit", PR.t("改译文"), "e", PR.t("当前段"), "edit"],
    ["redo", PR.t("让模型重译这段"), "", PR.t("当前段"), "retranslate"],
    ["page", PR.t("看这段的原页"), "p", PR.t("当前段"), "pages"], ["copy", PR.t("复制这段译文"), "c", PR.t("当前段")],
  ];
  const DEF_KEYS = Object.fromEntries(PR.KEY_ACTIONS.map(([id, , k]) => [id, k]));
  const DEF_FEATURES = Object.fromEntries(PR.FEATURES.map(([id, , on]) => [id, on]));
  const avoidInkKeyConflicts = keys => {
    for (const id of ["inkToggle", "inkEraser"]) {
      if (keys[id] && Object.entries(keys).some(([other, key]) => other !== id && key === keys[id])) keys[id] = "";
    }
    return keys;
  };

  const ui = PR.ls.get("easyread-ui", {});
  PR.features = Object.assign({}, DEF_FEATURES, ui.features || {});
  PR.keysOn = ui.keys_on !== false;
  // 只留目前還有的操作：舊版存下來的鍵位（例如已移除的貼紙快捷鍵）讀取時忽略
  const knownKeys = (keys) => Object.fromEntries(Object.entries(keys || {}).filter(([id]) => Object.prototype.hasOwnProperty.call(DEF_KEYS, id)));
  PR.keymap = avoidInkKeyConflicts(Object.assign({}, DEF_KEYS, knownKeys(PR.ls.get("easyread-keys", {}))));

  /* 沒有 PDF 的資料（網頁、純文字，meta.kind === "text"）：沒有原頁可以對照，原頁相關的功能一律關掉 */
  PR.noPdf = () => {
    const meta = (((PR.state || {}).paper || {}).meta) || {};
    return meta.kind === "text";
  };
  /* 文章（沒有 PDF）改用文章的說法（ticket 131）：論文筆記 → 文章筆記、論文開頭 → 文章開頭、第 N 頁 → 第 N 段（一段算一頁） */
  PR.art = (paperText, articleText) => (PR.noPdf() ? articleText : paperText);
  PR.pageLabel = (page) => (PR.noPdf() ? PR.t("第 {n} 段", { n: page }) : PR.t("第 {page} 页", { page }));
  /* 「關於」面板的翻譯進度（ticket 165）：PDF 算頁；文章算段（匯入時每段都在 done_pages，還沒翻的在 en_pages），
     原文本來就是中文（含簡體轉繁體）時不說翻譯 */
  PR.progressAbout = (meta, tr) => {
    meta = meta || {}; tr = tr || {};
    const n = (meta.pages || []).length, en = (tr.en_pages || []).length, done = (tr.done_pages || []).length;
    if (!PR.noPdf()) {
      return { title: en ? PR.t("英文原文") : PR.t("译文"),
               line: en ? PR.t("{done} / {n} 页，其中 {en} 页没有翻译。", { done, n, en }) : PR.t("{done} / {n} 页。", { done, n }) };
    }
    if (meta.same_language) return { title: PR.t("原文"), line: PR.t("共 {n} 段，原文就是中文，不用翻譯。", { n }) };
    if (!en) return { title: PR.t("譯文"), line: PR.t("共 {n} 段，都翻好了。", { n }) };
    return { title: PR.t("翻譯進度"), line: PR.t("共 {n} 段，{done} 段翻好了，{en} 段還是原文。", { n, done: Math.max(0, n - en), en }) };
  };
  const PDF_ONLY = new Set(["pages"]);
  PR.feature = (id) => !(PDF_ONLY.has(id) && PR.noPdf()) &&
    (PR.features[id] != null ? Boolean(PR.features[id]) : Boolean(DEF_FEATURES[id]));
  const show = (k) => (!k ? "" : k === " " ? PR.t("空格") : k.length === 1 ? k.toUpperCase() : k);
  PR.keyName = show;
  PR.keyOf = (id) => (PR.keysOn ? show(PR.keymap[id]) : "");
  PR.keyAction = function (k) {
    if (!PR.keysOn) return null;
    if (k === "+") k = "=";
    if (k === "_") k = "-";
    const a = PR.KEY_ACTIONS.find(([id, , , , need]) => PR.keymap[id] === k && (!need || PR.feature(need)));
    return a ? a[0] : null;
  };

  /* 设置页保存时调用：{features, keys_on, keys} */
  PR.applyUi = function (next, persist) {
    if (next.features) PR.features = Object.assign({}, DEF_FEATURES, next.features);
    if (next.keys_on != null) PR.keysOn = !!next.keys_on;
    if (next.keys) PR.keymap = avoidInkKeyConflicts(Object.assign({}, DEF_KEYS, knownKeys(next.keys)));
    const diff = Object.fromEntries(Object.entries(PR.keymap).filter(([id, k]) => DEF_KEYS[id] !== k));
    PR.ls.set("easyread-ui", { features: PR.features, keys_on: PR.keysOn });
    PR.ls.set("easyread-keys", diff);
    if (persist) {
      PR.savePrefs("ui", { features: PR.features, keys_on: PR.keysOn });
      PR.savePrefs("keys", Object.assign(Object.fromEntries(Object.keys(DEF_KEYS).map((id) => [id, null])), diff));
    }
    PR.emit && PR.emit("ui-changed");
  };
  PR.defaultKeys = () => Object.assign({}, DEF_KEYS);

  /* 服务端 prefs 到了之后以它为准 */
  PR.useServerUi = function (p) {
    const keys = p.keys ? Object.fromEntries(Object.entries(p.keys).filter(([, v]) => v !== null)) : null;
    PR.applyUi({ features: (p.ui || {}).features || PR.features, keys_on: (p.ui || {}).keys_on, keys: keys ? Object.assign({}, DEF_KEYS, keys) : PR.keymap }, false);
  };
})(window.PR);
