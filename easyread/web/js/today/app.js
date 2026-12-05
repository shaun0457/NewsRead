/* 今日新聞頁（ticket 15）：今天的資料，依重要度和追蹤對象列出，點開看相對於每個論點的判斷。
   畫面照核准的 Mockup A（docs/mockups/v1-a/today.html）。「先判斷，再看 AI」模式屬於判斷的 ticket（#37、#38），這裡還沒做。
   這頁顯示的是 AI 的看法：資料走 POST /api/today（要 X-Token），伺服器在回傳之前寫揭露紀錄（地點 = today），畫面只畫伺服器回來的。 */
window.PR = window.PR || {};
(function (PR) {
  "use strict";

  const LEVELS = ["high", "mid", "none", "low", "noise"];
  const DEFAULT_LEVELS = ["high", "mid", "none"];
  const PAGE = 50, MAX_LIMIT = 200;  // 跟伺服器的 DEFAULT_LIMIT / MAX_LIMIT 一致
  const TIMEOUT_MS = 20000;          // 等伺服器最多這麼久，超過就當失敗、可以重試
  const BADGE = { high: "h", mid: "m", low: "l", noise: "n", none: "u" };
  const NOISE_GROUP = "group:noise";  // 雜訊組 <details> 的 data-id（跟資料 ID 分開，資料 ID 沒有冒號）
  const own = (map, key) => Object.prototype.hasOwnProperty.call(map, key);
  const ENGINE = { codex: "Codex CLI", antigravity: "Antigravity CLI" };  // i18n-ok：產品名稱
  const joinList = (xs) => xs.join(PR.lang === "en" ? ", " : "、");  // i18n-ok：列表分隔符號
  /* 分類因為只有關不掉工具的 CLI 停著（ticket 104，伺服器的 triage_block） */
  const noTools = (S) => !!(S && S.triageBlock && S.triageBlock.reason === "no_tools");

  const T = () => ({
    levels: { high: PR.t("高"), mid: PR.t("中"), low: PR.t("低"), noise: PR.t("雜訊"), none: PR.t("沒有重要度") },
    badges: { none: PR.t("無") },  /* 徽章放不下「沒有重要度」：畫短的，念的還是完整的（#198） */
    groups: { high: PR.t("重要"), mid: PR.t("值得看"), low: PR.t("次要"), noise: PR.t("AI 判為雜訊"), none: PR.t("沒有重要度") },
    groupHints: { none: PR.t("等 AI 分類、分類失敗，或跟你的追蹤對象都無關") },
    relations: { bull: PR.t("偏多"), bear: PR.t("偏空"), neutral: PR.t("中性"), noise: PR.t("雜訊"),
                 strengthens: PR.t("加強"), weakens: PR.t("削弱"), related_no_change: PR.t("有關但不改變") },
    noise: { priced_in: PR.t("已反映"), rehash: PR.t("舊聞重炒"), no_new_info: PR.t("沒有新資訊"),
             unreliable: PR.t("來源不可靠"), unrelated: PR.t("無關"), short_term: PR.t("短期波動") },
    confidence: { low: PR.t("低"), mid: PR.t("中"), high: PR.t("高") },
    states: { pending: PR.t("等待 AI 分類"), failed: PR.t("分類失敗"), done: PR.t("分類時跟你的追蹤對象都無關") },
    topics: { markets: PR.t("市場行情"), company: PR.t("公司與財報"), industry: PR.t("產業與科技"), policy: PR.t("政策與政治"),
              macro: PR.t("總經與利率"), deals: PR.t("併購與資金"), personal: PR.t("理財與生活"), other: PR.t("其他") },
    topicAi: (topic) => PR.t("AI 主題：{topic} · 分類時跟你的追蹤對象都無關", { topic }),
    topicMine: (topic) => PR.t("主題：{topic} · 分類時跟你的追蹤對象都無關", { topic }),
    retryFailed: PR.t("重試沒有成功，等一下再試一次。"),
    trackedTitle: PR.t("還沒有追蹤對象，所以 AI 還沒辦法排重要度"),
    trackedBody: PR.t("重要度是相對你追蹤的公司、題材判斷的。加幾個你關心的（例如台積電、NVIDIA、AI 伺服器），之後分類的新聞就會排出高、中、低，並寫出為什麼。現在先照 AI 判斷的主題看。"),
    pendingNoTools: PR.t("等待 AI 分類：分類要 Claude Code、API key 或本機模型"),
    blocked: (n, engines) => PR.t("有 {n} 則等著分類，但現在沒有能分類的引擎：{engines} 可以閱讀和翻譯，不支援分類。分類要 Claude Code、API key 或本機模型。", { n, engines }),
    blockedNone: (n) => PR.t("有 {n} 則等著分類，但現在沒有能分類的引擎。分類要 Claude Code、API key 或本機模型。", { n }),
    toSettings: PR.t("到設定的 AI 模型"),
    ai: PR.t("AI："), preview: PR.t("只有預覽"), stale: PR.t("內容已更新，看法可能過期"), retro: PR.t("事後補判"),
    filters: PR.t("篩選"), filterImportance: PR.t("重要度"), filterEntity: PR.t("追蹤對象"), allEntities: PR.t("全部"),
    detail: PR.t("相對於每個論點的判斷"), detailEntities: PR.t("相對於每個追蹤對象的判斷"),
    thesisOf: (theme) => PR.t("題材：{theme}", { theme }),
    confidenceOf: (c) => PR.t("信心 {c}", { c }),
    gradeOf: (g) => PR.t("證據 {g} 級", { g }),
    importedAt: (t) => PR.t("{time} 匯入", { time: t }),
    importedTitle: PR.t("發布時間不明，這是匯入時間"),
    countOf: (n) => PR.t("共 {n} 則", { n }),
    countShownOf: (n, shown) => PR.t("共 {n} 則 · 顯示 {shown}", { n, shown }),
    shownOf: (shown, total) => PR.t("顯示 {shown} / {total} 則", { shown, total }),
    more: PR.t("顯示更多"), moreCapped: (n) => PR.t("沒顯示的還有 {n} 則，請用篩選縮小範圍。", { n }),
    truncated: PR.t("最近有動靜的資料太多，只讀了最新的一部分，今天有些資料可能沒列出。"),
    note: PR.t("這頁會顯示 AI 的重要度和理由，所以每顯示一則，系統就記一筆「揭露紀錄」；之後再對這則做判斷，就不算盲判。"),
    loadFailed: PR.t("無法載入今天的資料"), retry: PR.t("重試"), reset: PR.t("重設篩選"),
    errors: { timeout: PR.t("等太久沒有回應。資料沒有遺失，可以再試一次。"),
              network: PR.t("連不上 NewsRead 本機服務。確認 NewsRead 開著，再試一次。"),
              bad: PR.t("篩選條件不對。重設篩選再試一次。"),
              expired: PR.t("這個頁面開太久，連線憑證過期了。重新整理頁面再試一次。"),
              server: PR.t("本機資料庫暫時讀不到。資料沒有遺失。") },
    emptyTitle: PR.t("今天還沒有資料"),
    emptyBody: PR.t("今天還沒有新資料。可以新增追蹤對象，或貼一則新聞連結。"),
    emptyEntities: PR.t("新增追蹤對象"), emptyPaste: PR.t("＋ 貼網址"),
    noMatch: PR.t("這個篩選沒有資料。"),
    dayOf: (date) => PR.t("{date}（台北時間）", { date }),
    sourcesOf: (n) => PR.t("{n} 家媒體", { n }),
    sourcesTitle: PR.t("同一件事的各家報導"),
    unknownSource: PR.t("來源不明"), thisOne: PR.t("目前顯示"),
    earlierTitle: PR.t("今天加進來、較早發布的"), earlierHint: PR.t("你今天加進來的，但不是今天的新聞"),
    publishedOn: (d) => PR.t("發布 {date}", { date: d }),
    importedToday: (t) => PR.t("今天 {time} 匯入", { time: t }),
  });
  const esc = (s) => PR.esc(s);
  const label = (map, key) => (own(map, key) ? map[key] : String(key == null ? "" : key));

  /* ---------- 純函式（測試直接呼叫） ---------- */
  function params(S) {
    const levels = LEVELS.filter((l) => S.levels.includes(l));
    const out = { importance: (levels.length ? levels : DEFAULT_LEVELS).join(","), limit: Math.max(1, Math.min(MAX_LIMIT, S.limit || PAGE)) };
    if (S.entity) out.entity = S.entity;
    return out;
  }

  function toggleLevel(levels, level) {
    if (!LEVELS.includes(level)) return levels.slice();
    const next = levels.includes(level) ? levels.filter((l) => l !== level) : levels.concat(level);
    return LEVELS.filter((l) => next.includes(l));
  }

  function nextLimit(limit) { return Math.min(MAX_LIMIT, (limit || PAGE) + PAGE); }

  function readerHref(id) { return "/read/" + encodeURIComponent(id); }

  /* 錯誤只分種類，畫面用固定文案（不顯示伺服器或瀏覽器的原文） */
  function errorKind(error, timedOut) {
    if (timedOut) return "timeout";
    const status = error && error.status;
    if (!status) return "network";
    if (status === 400) return "bad";
    return status === 403 ? "expired" : "server";
  }

  function time(item) {
    const d = new Date(item.at);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString(PR.lang === "en" ? "en-GB" : "zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Taipei" });
  }

  /* 發布在 date（台北，YYYY-MM-DD）以外的日子：顯示日期，不只時間。沒有 date 時當成同一天 */
  function otherDay(at, date) {
    const d = new Date(at);
    if (!date || Number.isNaN(d.getTime())) return false;
    return d.toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" }) !== date;
  }

  /* 月/日 時:分（台北）：較早發布的那一區顯示發布日期 */
  function dayTime(at) {
    const d = new Date(at);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleString(PR.lang === "en" ? "en-GB" : "zh-TW",
      { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Taipei" });
  }

  /* inHeading：組標題裡緊接著就是完整名稱，短徽章只給眼睛看 */
  function badge(level, tx, inHeading) {
    const cls = own(BADGE, level) ? BADGE[level] : "u", name = label(tx.levels, level);
    if (!own(tx.badges, level)) return `<span class="imp ${cls}">${esc(name)}</span>`;
    const short = esc(tx.badges[level]);
    return inHeading ? `<span class="imp ${cls}" aria-hidden="true">${short}</span>`
      : `<span class="imp ${cls}" title="${esc(name)}"><span aria-hidden="true">${short}</span><span class="sr-only">${esc(name)}</span></span>`;
  }

  /* 選擇器裡的屬性值：資料 ID 只有英數和 _-:.，保險起見照樣跳脫 */
  const q = (s) => (typeof CSS !== "undefined" && CSS.escape ? CSS.escape(String(s)) : String(s).replace(/["\\]/g, "\\$&"));

  /* 沒有 AI 看法的那則寫出原因：等分類、分類失敗，或分類完了但跟追蹤對象都無關（寫出主題，#198） */
  function stateText(item, tx, S) {
    if (item.state === "pending" && noTools(S)) return tx.pendingNoTools;
    if (item.state === "done" && own(tx.topics, item.topic)) return (item.topic_by === "user" ? tx.topicMine : tx.topicAi)(tx.topics[item.topic]);
    return label(tx.states, item.state);
  }

  /* 分類失敗的那則可以重試（#198）；按鈕的名稱帶標題，螢幕閱讀器的按鈕清單分得出是哪一則 */
  function retryHtml(item, tx, S, title) {
    if (item.state !== "failed") return "";
    // 同時只送一個重試：有一則在跑時，每一則的按鈕都標成不能按，跑完就恢復（使用者 2026-12-05 決定，#208）
    const busy = S && S.retrying ? ' aria-disabled="true"' : "";
    const failed = S && S.retryFailed === item.id ? ` <span class="retry-failed">${esc(tx.retryFailed)}</span>` : "";
    return ` · <button type="button" class="linkish" data-act="retry-item" data-id="${esc(item.id)}"${busy}>${esc(tx.retry)}`
      + `<span class="sr-only" data-no-i18n>：${esc(title)}</span></button>${failed}`;  // i18n-ok：標點
  }

  function judgeLine(j, tx, withGrade) {
    const noise = j.noise_kind ? `<span class="chip">${esc(label(tx.noise, j.noise_kind))}</span>` : "";
    const grade = withGrade && j.grade ? `<span class="chip">${esc(tx.gradeOf(j.grade))}</span>` : "";
    return `<span class="chip ai">${esc(label(tx.relations, j.relation))}</span>${noise}${grade}`
      + `<span class="muted">${esc(tx.confidenceOf(label(tx.confidence, j.confidence)))}</span>`;
  }

  function detailHtml(item, tx) {
    tx = tx || T();
    const theses = item.theses || [], ents = item.entities || [];
    if (!theses.length && !ents.length) return "";
    const rows = (list, kind) => list.map((j) => {
      const name = kind === "thesis" ? (j.claim || j.id) : (j.name || j.id);
      const sub = kind === "thesis" && j.theme_name ? `<span class="sub" data-no-i18n>${esc(tx.thesisOf(j.theme_name))}</span>` : "";
      return `<li><div class="jh">${badge(j.importance, tx)}<b data-no-i18n>${esc(name)}</b>${sub}</div>`
        + `<div class="jm">${judgeLine(j, tx, kind === "thesis")}</div><div class="jr" data-no-i18n>${esc(j.reason || "")}</div></li>`;
    }).join("");
    let h = `<details class="detail" data-id="${esc(item.id)}"><summary>${esc(theses.length ? tx.detail : tx.detailEntities)}</summary>`;
    if (theses.length) h += `<ul class="judges">${rows(theses, "thesis")}</ul>`;
    if (ents.length) h += (theses.length ? `<h4>${esc(tx.detailEntities)}</h4>` : "") + `<ul class="judges">${rows(ents, "entity")}</ul>`;
    return h + `</details>`;
  }

  /* 同一件事有好幾家報導（Story，ticket 20）：收合的清單，點開看各家來源 */
  function sourcesHtml(item, tx, date) {
    tx = tx || T();
    const list = Array.isArray(item.sources) ? item.sources : [];
    if (list.length < 2) return "";
    const rows = list.map((src) => {
      const t = time(src);
      const when = !t ? "" : src.time_known === false ? tx.importedAt(t) : otherDay(src.at, date) ? tx.publishedOn(dayTime(src.at)) : t;
      const name = src.publisher ? `<span data-no-i18n>${esc(src.publisher)}</span>` : esc(tx.unknownSource);
      const mark = src.id === item.id ? ` <span class="muted">${esc(tx.thisOne)}</span>` : "";
      return `<li><a href="${esc(readerHref(src.id))}"${src.id === item.id ? ' aria-current="true"' : ""}>${name}</a>`
        + (when ? ` <span class="muted">${esc(when)}</span>` : "") + mark + `</li>`;
    }).join("");
    return `<details class="sources" data-id="${esc("src:" + item.id)}"><summary title="${esc(tx.sourcesTitle)}">`
      + `${esc(tx.sourcesOf(list.length))}</summary><ul>${rows}</ul></details>`;
  }

  function rowHtml(item, tx, index, S, earlier) {
    tx = tx || T();
    const t = time(item);
    const date = S && S.date;
    let when = !t ? "" : item.time_known === false
      ? `<span title="${esc(tx.importedTitle)}">${esc(tx.importedAt(t))}</span>`
      : otherDay(item.at, date) ? `<span>${esc(tx.publishedOn(dayTime(item.at)))}</span>` : `<span>${esc(t)}</span>`;  // 併進今天 Story 的較早報導
    if (earlier) {  // 較早發布、今天匯入（ticket 163）：發布日期和今天幾點匯入
      const pub = dayTime(item.at), added = item.added_at ? time({ at: item.added_at }) : "";
      when = (pub ? `<span>${esc(tx.publishedOn(pub))}</span>` : "") + (added ? `<span>${esc(tx.importedToday(added))}</span>` : "");
    }
    const meta = [item.publisher ? `<span data-no-i18n>${esc(item.publisher)}</span>` : "", when,
                  item.preview_only ? `<span class="chip warn">${esc(tx.preview)}</span>` : "",
                  item.stale ? `<span class="chip warn">${esc(tx.stale)}</span>` : "",
                  item.retrospective ? `<span class="chip">${esc(tx.retro)}</span>` : ""].filter(Boolean).join("");
    const ents = (item.entities || []).filter((e) => e.noise_kind !== "unrelated").slice(0, 6)
      .map((e) => `<span class="chip entity" data-no-i18n>${esc(e.name || e.id)}</span>`).join("");
    const top = item.top ? `<span class="chip ai">${esc(tx.ai)}${esc(label(tx.relations, item.top.relation))}·${esc(label(tx.confidence, item.top.confidence))}</span>` : "";
    const at = index == null ? "" : ` data-i="${Number(index)}"`;
    // 主標題和資料庫一樣挑：英文新聞翻好後中文在上、原文在下（ticket 161）；副標題和主標題一樣、或原文本來就是中文（簡體轉繁體）就不顯示
    const tt = PR.titles && (item.title_zh || item.title_en) ? PR.titles(item) : { main: item.title, sub: "" };
    const sub = tt.sub && tt.sub !== tt.main && !item.same_language ? `<div class="t-sub" lang="${esc(tt.subLang || "")}" data-no-i18n>${esc(tt.sub)}</div>` : "";
    const why = item.top
      ? `<div class="why"><b>${esc(tx.ai)}</b><span data-no-i18n>${esc(item.top.reason)}</span></div>`
      : `<div class="why muted${item.state === "failed" ? " failed" : ""}">${esc(stateText(item, tx, S))}${retryHtml(item, tx, S, tt.main)}</div>`;
    return `<article class="story"${at} data-id="${esc(item.id)}"><div class="aside">${badge(item.importance, tx)}</div>`
      + `<div class="t"><a href="${esc(readerHref(item.id))}" data-no-i18n>${esc(tt.main)}</a>${sub}</div>`
      + `<div class="meta">${meta}</div>${sourcesHtml(item, tx, date)}${why}`
      + (ents || top ? `<div class="ents">${ents}${top}</div>` : "") + detailHtml(item, tx) + `</article>`;
  }

  function filtersHtml(S, tx) {
    const counts = S.counts || {};
    const levels = LEVELS.map((l) => `<label><input type="checkbox" data-level="${l}"${S.levels.includes(l) ? " checked" : ""}> ${esc(tx.levels[l])}`
      + ` <span class="n">${Number(counts[l]) || 0}</span></label>`).join("");
    const ents = `<label><input type="radio" name="entity" data-entity=""${S.entity ? "" : " checked"}> ${esc(tx.allEntities)}</label>`
      + (S.entities || []).map((e) => `<label><input type="radio" name="entity" data-entity="${esc(e.id)}"${S.entity === e.id ? " checked" : ""}>`
        + ` <span data-no-i18n>${esc(e.name)}</span> <span class="n">${Number(e.count) || 0}</span></label>`).join("");
    return `<aside class="filters" aria-label="${esc(tx.filters)}"><fieldset><legend>${esc(tx.filterImportance)}</legend>${levels}</fieldset>`
      + `<fieldset><legend>${esc(tx.filterEntity)}</legend>${ents}</fieldset></aside>`;
  }

  /* 依重要度分組（伺服器已經依重要度排好）；雜訊那組收合 */
  function groupsHtml(S, tx) {
    const counts = S.counts || {};
    let index = 0, h = "";
    for (const level of LEVELS) {
      const items = S.items.filter((i) => (LEVELS.includes(i.importance) ? i.importance : "none") === level);
      if (!items.length) continue;
      const n = Math.max(Number(counts[level]) || 0, items.length);
      const count = n > items.length ? tx.countShownOf(n, items.length) : tx.countOf(n);
      const hint = own(tx.groupHints, level) ? tx.groupHints[level] + " · " : "";
      const title = `${badge(level, tx, true)} ${esc(tx.groups[level])} <span class="count">${esc(hint + count)}</span>`;
      const rows = items.map((i) => rowHtml(i, tx, index++, S)).join("");
      h += level === "noise"
        ? `<details class="group noise-group" data-id="${NOISE_GROUP}"><summary class="section-title">${title}</summary><div class="card noise-list">${rows}</div></details>`
        : `<section class="group"><h2 class="section-title">${title}</h2><div class="card">${rows}</div></section>`;
    }
    return h;
  }

  /* 今天匯入、發布在今天以前的（ticket 163）：放在今天的列表後面，不分重要度組，伺服器已經依重要度排好 */
  function earlierHtml(S, tx) {
    const list = Array.isArray(S.earlier) ? S.earlier : [];
    if (!list.length) return "";
    const n = Math.max(Number(S.earlierTotal) || 0, list.length);
    const count = n > list.length ? tx.countShownOf(n, list.length) : tx.countOf(n);
    return `<section class="group earlier" aria-labelledby="earlierTitle"><h2 class="section-title" id="earlierTitle">${esc(tx.earlierTitle)}`
      + ` <span class="count">${esc(count)}</span><span class="hint">${esc(tx.earlierHint)}</span></h2>`
      + `<div class="card">${list.map((i) => rowHtml(i, tx, null, S, true)).join("")}</div></section>`;
  }

  /* 還沒有追蹤對象（#198）：重要度是相對追蹤對象判斷的，沒有時每則都在「沒有重要度」，先說為什麼、怎麼辦 */
  function trackedHtml(S, tx) {
    if (S.tracked !== 0) return "";
    return `<article class="banner info tracked-hint" aria-labelledby="trackedHint"><div><h2 id="trackedHint">${esc(tx.trackedTitle)}</h2>`
      + `<p>${esc(tx.trackedBody)}</p></div><footer><a class="btn sm" href="/entities">${esc(tx.emptyEntities)}</a></footer></article>`;
  }

  function listHtml(S, tx) {
    const all = LEVELS.reduce((n, l) => n + (Number((S.counts || {})[l]) || 0), 0);
    const earlier = earlierHtml(S, tx);
    if (!S.items.length) {
      if (!all && !S.entity) {  // 今天沒有新資料：只有較早發布的那幾則時照樣說明為什麼沒有重要度（#208）
        const card = earlier ? trackedHtml(S, tx) : "";
        // 說明卡已經有「新增追蹤對象」：空狀態不再放一個一樣的連結（使用者 2026-12-06 決定，#210）
        return card + `<div class="empty"><h2>${esc(tx.emptyTitle)}</h2><p>${esc(tx.emptyBody)}</p>`
          + `<p class="acts">${card ? "" : `<a class="btn sm" href="/entities">${esc(tx.emptyEntities)}</a>`}`
          + `<button type="button" class="btn sm line" data-act="paste">${esc(tx.emptyPaste)}</button></p></div>` + earlier;
      }
      return trackedHtml(S, tx) + `<div class="empty"><p>${esc(tx.noMatch)}</p></div>` + earlier;
    }
    let h = trackedHtml(S, tx) + `<p class="muted shown">${esc(tx.shownOf(S.items.length, S.total))}</p>${groupsHtml(S, tx)}`;
    if (S.more) {
      h += S.limit < MAX_LIMIT
        ? `<p><button type="button" class="btn ghost" data-act="more"${S.busy ? ' aria-disabled="true"' : ""}>${esc(tx.more)}</button></p>`
        : `<p class="muted">${esc(tx.moreCapped(S.total - S.items.length))}</p>`;
    }
    return h + earlier;
  }

  function errorHtml(S, tx) {
    return `<div class="empty" role="alert"><h2>${esc(tx.loadFailed)}</h2><p>${esc(own(tx.errors, S.error) ? tx.errors[S.error] : tx.errors.server)}</p>`
      + `<p class="acts"><button type="button" class="btn sm" data-act="retry">${esc(tx.retry)}</button>`
      + `<button type="button" class="btn sm line" data-act="reset">${esc(tx.reset)}</button></p></div>`;
  }

  /* 今天有待分類的、而分類只能等 Claude Code、API key 或本機模型時（ticket 104） */
  function blockedHtml(S, tx) {
    const n = Number(S.pending) || 0;
    if (!noTools(S) || n < 1) return "";
    const engines = (Array.isArray(S.triageBlock.engines) ? S.triageBlock.engines : []).filter((e) => own(ENGINE, e)).map((e) => ENGINE[e]);
    const text = engines.length ? tx.blocked(n, joinList(engines)) : tx.blockedNone(n);
    return `<div class="banner warn"><span class="ico">!</span><div>${esc(text)}`
      + `<div class="acts"><a class="btn sm" href="/settings#models">${esc(tx.toSettings)}</a></div></div></div>`;
  }

  function viewHtml(S) {
    const tx = T();
    if (S.status === "loading") {
      return `<div class="card" style="padding:16px; display:grid; gap:12px" aria-busy="true"><div class="skel" style="width:40%"></div><div class="skel" style="width:90%"></div><div class="skel" style="width:70%"></div></div>`;
    }
    const warn = (S.status !== "error" && S.truncated ? `<div class="banner warn"><span class="ico">!</span><div>${esc(tx.truncated)}</div></div>` : "")
      + (S.status !== "error" ? blockedHtml(S, tx) : "");
    const main = S.status === "error" ? errorHtml(S, tx) : listHtml(S, tx);
    return `<p class="today-note">${esc(tx.note)}</p>${warn}<div class="t-layout">${filtersHtml(S, tx)}<div>${main}</div></div>`;
  }

  /* 畫完之後要把焦點放回哪裡（鍵盤和螢幕閱讀器使用者不會被丟回頁首） */
  function focusFor(target) {
    if (!target || !target.dataset) return null;
    if (target.dataset.level) return `input[data-level="${target.dataset.level}"]`;
    if (target.dataset.entity !== undefined) return { entity: target.dataset.entity };
    return null;
  }

  /* ---------- 頁面 ---------- */
  const S = { status: "loading", levels: DEFAULT_LEVELS.slice(), entity: "", limit: PAGE, items: [], counts: {}, entities: [],
              total: 0, more: false, truncated: false, date: "", busy: false, error: null, pending: 0, triageBlock: null,
              earlier: [], earlierTotal: 0, tracked: null, retrying: null, retryFailed: null };
  let seq = 0;

  function find(view, focus) {
    if (!focus) return null;
    if (Array.isArray(focus)) {  // 依序找，找到第一個能用的（請求失敗或資料變少時退回按鈕或篩選）
      for (const f of focus) { const el = find(view, f); if (el && !el.disabled) return el; }
      return null;
    }
    if (typeof focus === "string") return view.querySelector(focus);
    return Array.from(view.querySelectorAll("input[data-entity]")).find((el) => el.dataset.entity === focus.entity) || null;
  }

  function render(focus) {
    const view = PR.$("#view");
    if (!view) return;
    const open = new Set(Array.from(view.querySelectorAll ? view.querySelectorAll("details[open][data-id]") : []).map((d) => d.dataset.id));
    view.innerHTML = viewHtml(S);
    view.setAttribute("aria-busy", S.busy ? "true" : "false");
    if (open.size && view.querySelectorAll) view.querySelectorAll("details[data-id]").forEach((d) => { if (open.has(d.dataset.id)) d.open = true; });
    const day = PR.$("#day");
    if (day) day.textContent = S.status === "ready" && S.date ? T().dayOf(S.date) : "";
    const live = PR.$("#todayStatus");
    if (live) live.textContent = S.status !== "ready" ? "" : S.retryFailed ? T().retryFailed : T().shownOf(S.items.length, S.total);
    const el = view.querySelector ? find(view, focus) : null;
    if (!el) return;
    const fold = el.closest ? el.closest("details") : null;
    if (fold && !fold.open) fold.open = true;  // 目標在收起的雜訊組裡：先打開，不然 focus 不會生效
    el.focus();
  }

  async function load(quiet, focus) {
    const mine = ++seq;
    S.busy = true;
    if (!quiet) S.status = "loading";
    render(focus);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PR.today.timeoutMs);
    try {
      const data = await PR.api("/api/today", { method: "POST", body: params(S), signal: ctrl.signal });
      if (mine !== seq) return;  // 後面又發了一次，這次的結果過期了
      if (ctrl.signal.aborted) throw new Error("timeout");  // 讀 body 時才逾時：PR.api 會回 {}，不能當成「今天沒有資料」
      const before = S.entities;
      Object.assign(S, { items: Array.isArray(data.items) ? data.items : [], counts: data.counts || {},
                         entities: Array.isArray(data.entities) ? data.entities : [], total: data.total || 0, more: !!data.more,
                         truncated: !!data.truncated, date: data.date || "", status: "ready", error: null,
                         pending: Number(data.pending) || 0, triageBlock: data.triage_block || null,
                         earlier: Array.isArray(data.earlier) ? data.earlier : [], earlierTotal: Number(data.earlier_total) || 0,
                         tracked: data.tracked == null ? null : Number(data.tracked), retryFailed: null });
      if (S.entity && !S.entities.some((e) => e.id === S.entity)) {  // 選的對象這次沒資料：名稱沿用上一次的，不顯示 ID
        const old = (before || []).find((e) => e.id === S.entity);
        S.entities = S.entities.concat({ id: S.entity, name: old ? old.name : S.entity, count: 0 });
      }
    } catch (e) {
      if (mine !== seq) return;
      S.status = "error";
      S.error = errorKind(e, ctrl.signal.aborted);
    } finally {
      clearTimeout(timer);
    }
    S.busy = false;
    render(focus);
  }

  function onChange(ev) {
    const t = ev.target;
    if (t.dataset.level) {
      const next = toggleLevel(S.levels, t.dataset.level);
      if (!next.length) { t.checked = true; return; }  // 至少留一個
      S.levels = next; S.limit = PAGE; return load(true, focusFor(t));
    }
    if (t.dataset.entity !== undefined) {
      S.entity = t.dataset.entity; S.limit = PAGE; return load(true, focusFor(t));
    }
  }

  function onClick(ev) {
    const b = ev.target.closest("[data-act]");
    if (!b) return;
    const act = b.dataset.act;
    if (act === "retry") return load(false, ["[data-act=retry]", "input[data-level]"]);
    if (act === "reset") {
      Object.assign(S, { levels: DEFAULT_LEVELS.slice(), entity: "", limit: PAGE });
      return load(false, "input[data-level]");
    }
    if (act === "retry-item") return retryItem(b.dataset.id);
    if (act === "paste") { if (PR.openIngest) PR.openIngest(""); return; }
    if (act === "more" && !S.busy) {
      const first = S.items.length;  // 新載入的第一則：焦點放在它的標題
      S.limit = nextLimit(S.limit);
      return load(true, [`.story[data-i="${first}"] .t a`, "[data-act=more]", "[data-act=retry]", "input[data-level]"]);
    }
  }

  /* 分類失敗的那則重試（POST /api/triage/<id>/retry，等最多 timeoutMs）：成功就重新載入（那則變成等待分類），
     焦點放到它的標題；已經分類完或不在了（400、404）也重新載入看現況；其他失敗留在按鈕上，寫出沒成功 */
  async function retryItem(id) {
    if (!id || S.retrying) return;
    const button = `[data-act=retry-item][data-id="${q(id)}"]`;
    S.retrying = id; S.retryFailed = null;
    render(button);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PR.today.timeoutMs);
    let ok = true;
    try {
      await PR.api("/api/triage/" + encodeURIComponent(id) + "/retry", { method: "POST", body: {}, signal: ctrl.signal });
      if (ctrl.signal.aborted) throw new Error("timeout");
    } catch (e) {
      ok = !ctrl.signal.aborted && !!e && (e.status === 400 || e.status === 404);
    } finally {
      clearTimeout(timer);
    }
    S.retrying = null;
    if (!ok) { S.retryFailed = id; render(button); return; }
    return load(true, [`.story[data-id="${q(id)}"] .t a`, "input[data-level]"]);
  }

  PR.today = { params, toggleLevel, nextLimit, readerHref, errorKind, rowHtml, detailHtml, sourcesHtml, earlierHtml, viewHtml, focusFor,
               load, onChange, onClick, retryItem, trackedHtml, state: S, timeoutMs: TIMEOUT_MS, DEFAULT_LEVELS, PAGE, MAX_LIMIT };

  document.addEventListener("DOMContentLoaded", () => {
    const view = PR.$("#view");
    if (!view) return;
    view.addEventListener("change", onChange);
    view.addEventListener("click", onClick);
    load();
  });
})(window.PR);
