/* 自動分類（ticket 176）：AI 分類新聞時順便給一個主題，資料庫側欄依主題分區；使用者可以換。
   - 每則新聞的主題 = 使用者放的（item.json 的 topic）優先，沒有就用 AI 最新一次分類的（topic_ai），兩個都沒有算「未分類」。
   - 只有新聞（kind = text）有主題；PDF 不分類，不出現在這一區。
   - 側欄每個主題是一個檢視（L.VIEWS 裡 "topic:<代號>"），點了篩選清單；把新聞拖到主題上就換過去。
   - 「換主題…」在資料的右鍵選單和詳情的「改」按鈕；「交回 AI 判斷」清掉使用者放的。 */
(function (PR) {
  "use strict";
  const L = PR.lib;
  const TOPICS = [
    ["markets", PR.t("市場行情")], ["company", PR.t("公司與財報")], ["industry", PR.t("產業與科技")], ["policy", PR.t("政策與政治")],
    ["macro", PR.t("總經與利率")], ["deals", PR.t("併購與資金")], ["personal", PR.t("理財與生活")], ["other", PR.t("其他")],
  ];
  const KEYS = TOPICS.map(([k]) => k);
  const NONE = "none";
  const valid = (k) => KEYS.includes(k);
  L.TOPIC_KEYS = KEYS;
  L.isNews = (i) => Boolean(i) && i.kind === "text";
  L.topicOf = (i) => (!L.isNews(i) ? "" : valid(i.topic) ? i.topic : valid(i.topic_ai) ? i.topic_ai : "");
  L.topicLabel = (k) => { const t = TOPICS.find(([key]) => key === k); return t ? t[1] : PR.t("未分類"); };
  const inTopic = (k) => (i) => L.isNews(i) && !i.archived && (k === NONE ? !L.topicOf(i) : L.topicOf(i) === k);
  /* 側欄的檢視：[key, 名稱, 圖示, 篩選]，跟 sidebar.js 的內建分類同一個格式 */
  L.TOPIC_VIEWS = TOPICS.map(([k, label]) => ["topic:" + k, label, "folder", inTopic(k)]).concat([["topic:" + NONE, PR.t("未分類"), "folder", inTopic(NONE)]]);
  L.topicKey = (view) => (typeof view === "string" && view.startsWith("topic:") && valid(view.slice(6)) ? view.slice(6) : "");

  /* 換主題：可以一次換好幾則（拖曳多選）；提示裡可以復原成換之前的樣子。回傳實際換了幾則。
     放到現在就在的主題不算換（不會把 AI 判斷的釘成你改的）；交回 AI 判斷只動你改過的。 */
  L.setTopic = function (ids, topic) {
    if (topic !== "" && !valid(topic)) return 0;
    const its = ids.map(L.byId).filter((i) => L.isNews(i) && (topic === "" ? valid(i.topic) : L.topicOf(i) !== topic));
    if (!its.length) return 0;
    const before = its.map((i) => [i.id, { topic: i.topic || "" }]);
    L.patchMany(its.map((i) => [i.id, { topic }]));
    const undo = { label: PR.t("復原"), fn: () => L.patchMany(before) };
    if (topic === "") PR.toast(its.length > 1 ? PR.t("{n} 則交回 AI 判斷主題", { n: its.length }) : PR.t("已交回 AI 判斷主題"), undo);
    else PR.toast(its.length > 1 ? PR.t("已把 {n} 則移到「{name}」", { n: its.length, name: L.topicLabel(topic) }) : PR.t("已移到「{name}」", { name: L.topicLabel(topic) }), undo);
    return its.length;
  };

  /* 主題選單：目前的打勾；上面一行灰字寫 AI 判斷的是什麼；使用者改過的多一項「交回 AI 判斷」 */
  L.topicMenuItems = function (id) {
    const i = L.byId(id);
    if (!L.isNews(i)) return [];
    const now = L.topicOf(i);
    const ai = valid(i.topic_ai) ? L.topicLabel(i.topic_ai) : PR.t("還沒分類");
    return [{ label: PR.t("AI 判斷：{name}", { name: ai }), disabled: true, fn: () => {} }]
      .concat(TOPICS.map(([k, label]) => ({ label: (now === k ? "✓ " : "　 ") + label, fn: () => L.setTopic([id], k) })))
      .concat(valid(i.topic) ? ["-", { label: PR.t("交回 AI 判斷"), icon: "redo", fn: () => L.setTopic([id], "") }] : []);
  };
  L.topicMenu = (id, where) => PR.menu(where, L.topicMenuItems(id));

  /* 詳情（新聞）裡的「主題」那一列 */
  L.topicDetailHtml = function (i) {
    if (!L.isNews(i)) return "";
    const now = L.topicOf(i);
    const mine = valid(i.topic);
    const name = PR.titles ? PR.titles(i).short : i.title_zh || i.title_en || "";
    const how = mine ? PR.t("你改的（AI 判斷：{name}）", { name: valid(i.topic_ai) ? L.topicLabel(i.topic_ai) : PR.t("還沒分類") })
      : now ? PR.t("AI 判斷") : PR.t("AI 還沒分類");
    return "<span>" + PR.t("主題") + '</span><span class="topic-line"><span>' + PR.esc(L.topicLabel(now)) + '</span><small>' + PR.esc(how) + "</small>" +
      '<button class="btn sm line" data-d="topic" aria-haspopup="menu" aria-label="' + PR.esc(PR.t("改「{name}」的主題", { name })) + '">' + PR.t("改") + "</button>" +
      (mine ? '<button class="btn sm line" data-d="topicreset">' + PR.t("交回 AI 判斷") + "</button>" : "") + "</span>";
  };
})(window.PR);
