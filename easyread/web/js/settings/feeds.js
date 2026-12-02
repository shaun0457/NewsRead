/* 設定頁的「RSS 來源」區（ticket 19）：列出新聞 RSS、加一個、移除、立即抓取。
   API 見 docs/api.md 4.68；排程每 15 分鐘抓一輪，這裡只是看狀態和手動操作。 */
window.PR = window.PR || {};
(function (PR) {
  "use strict";

  const T = () => ({
    source: PR.t("來源"), lastOk: PR.t("上次成功"), status: PR.t("狀態"), actions: PR.t("操作"),
    ok: PR.t("正常"), pending: PR.t("等待第一次抓取"), fetching: PR.t("抓取中…"), failed: PR.t("抓取失敗"),
    never: PR.t("還沒有"), soon: PR.t("15 分鐘內會抓"),
    remove: PR.t("移除"), confirmRemove: PR.t("確定移除？"), retry: PR.t("立即重試"), fetchNow: PR.t("立即抓取"),
    add: PR.t("＋ 新增"), adding: PR.t("確認中…"), urlLabel: PR.t("RSS 網址"),
    urlHint: PR.t("貼上新聞網站的 RSS 或 Atom 網址，新文章會自動匯入資料庫。"),
    empty: PR.t("還沒有 RSS 來源。加一個新聞網站的 RSS，之後新文章會自動匯入、翻譯和分類。"),
    loadFailed: PR.t("讀不到 RSS 清單，請重新整理頁面。"), busy: PR.t("正在抓取，請稍後再試。"),
    needUrl: PR.t("請貼上 RSS 網址。"), opFailed: PR.t("沒有成功，請再試一次。"),
  });
  const esc = (s) => PR.esc(s);
  const attr = (s) => PR.esc(s).replace(/"/g, "&quot;");

  /* 狀態格：{label, cls, sub}。busy = 這一列正在抓 */
  function status(feed, busy, tx) {
    if (busy) return { label: tx.fetching, cls: "", sub: "" };
    if (feed.error) {
      const label = feed.failures > 1 ? PR.t("連續 {n} 次失敗", { n: feed.failures }) : tx.failed;
      const next = feed.next_at ? PR.t("下次重試 {time}", { time: PR.shortTime(feed.next_at) }) : "";
      return { label, cls: "bad", sub: [feed.error_message, next].filter(Boolean).join(" · ") };
    }
    if (!feed.last_attempt) return { label: tx.pending, cls: "", sub: tx.soon };
    return { label: tx.ok, cls: "ok", sub: "" };
  }

  /* 純函式（測試直接呼叫）。state = {feeds, max, loaded, failed, busy: {id: "fetch" | "confirm"}, adding, url, error} */
  function html(state, tx) {
    tx = tx || T();
    const feeds = state.feeds || [];
    const busy = state.busy || {};
    let list;
    if (state.failed) list = `<p class="hint bad">${esc(tx.loadFailed)}</p>`;
    else if (!state.loaded) list = "";
    else if (!feeds.length) list = `<p class="hint">${esc(tx.empty)}</p>`;
    else {
      const rows = feeds.map((f) => {
        const st = status(f, busy[f.id] === "fetch", tx);
        const name = f.title || f.url;
        const confirm = busy[f.id] === "confirm";
        const working = busy[f.id] === "fetch";
        const fetchBtn = `<button type="button" class="btn sm${f.error ? "" : " ghost"}" data-act="retry" data-id="${attr(f.id)}"` +
          `${working ? " disabled" : ""}>${esc(f.error ? tx.retry : tx.fetchNow)}</button>`;
        const removeBtn = `<button type="button" class="btn sm ${confirm ? "danger" : "ghost"}" data-act="remove" data-id="${attr(f.id)}"` +
          ` aria-label="${attr((confirm ? tx.confirmRemove : tx.remove) + " " + name)}"${working ? " disabled" : ""}>` +
          `${esc(confirm ? tx.confirmRemove : tx.remove)}</button>`;
        return `<tr><th scope="row" data-no-i18n><span class="name">${esc(name)}</span>` +
          (f.title ? `<span class="sub num">${esc(f.url)}</span>` : "") + `</th>` +
          `<td class="num" data-label="${attr(tx.lastOk)}">${esc(f.last_success ? PR.shortTime(f.last_success) : tx.never)}</td>` +
          `<td data-label="${attr(tx.status)}"><span class="chip${st.cls ? " " + st.cls : ""}">${esc(st.label)}</span>` +
          (st.sub ? `<span class="sub">${esc(st.sub)}</span>` : "") + `</td>` +
          `<td class="acts">${fetchBtn}${removeBtn}</td></tr>`;
      }).join("");
      list = `<div class="feeds-wrap" tabindex="0" role="region" aria-labelledby="rss-title"><table class="tbl feeds">` +
        `<thead><tr><th scope="col">${esc(tx.source)}</th><th scope="col">${esc(tx.lastOk)}</th>` +
        `<th scope="col">${esc(tx.status)}</th><th scope="col"><span class="visually-hidden">${esc(tx.actions)}</span></th></tr></thead>` +
        `<tbody>${rows}</tbody></table></div>`;
    }
    const full = state.loaded && state.max && feeds.length >= state.max;
    const err = state.error || "";
    const hint = full ? PR.t("最多 {max} 個來源。", { max: state.max }) : tx.urlHint;
    const form = `<form id="feed-add" class="feed-add" novalidate>` +
      `<label for="f-feed-url">${esc(tx.urlLabel)}</label>` +
      `<div class="row"><input class="input num" id="f-feed-url" name="url" type="text" inputmode="url" autocomplete="off"` +
      ` autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="done" maxlength="2000" required` +
      ` placeholder="https://" value="${attr(state.url || "")}" aria-describedby="f-feed-hint f-feed-err"` +
      `${err ? ' aria-invalid="true"' : ""}${state.adding || full ? " disabled" : ""}>` +
      `<button type="submit" class="btn"${state.adding || full ? " disabled" : ""}>${esc(state.adding ? tx.adding : tx.add)}</button></div>` +
      `<p class="hint" id="f-feed-hint">${esc(hint)}</p>` +
      `<p class="hint bad" id="f-feed-err" aria-live="polite">${esc(err)}</p></form>`;
    return list + form;
  }

  /* 錯誤訊息：伺服器回的固定訊息（4xx）照用，其他用通用的一句 */
  function errorText(e, fallback) {
    const data = (e && e.data) || {};
    return e && e.status && e.status < 500 && typeof data.error === "string" && data.error ? data.error : fallback;
  }

  PR.settingsFeeds = { html, status, errorText };

  const state = { feeds: [], max: 0, loaded: false, failed: false, busy: {}, adding: false, url: "", error: "" };
  const confirmTimers = {};

  function render(focus) {
    const view = PR.$("#rss-view");
    if (!view) return;
    const typed = PR.$("#f-feed-url", view);
    if (typed && !state.adding) state.url = typed.value;  // 重畫時保留還沒送出的網址
    view.innerHTML = html(state);
    if (focus) { const el = PR.$(focus, view); if (el) el.focus(); }
  }

  async function load() {
    try {
      const d = await PR.api("/api/feeds");
      state.feeds = Array.isArray(d.feeds) ? d.feeds : [];
      state.max = d.max || 0;
      state.loaded = true;
      state.failed = false;
    } catch (_) {
      state.failed = !state.loaded;
    }
    render();
  }

  async function token() {
    if (PR.token) return;
    try {
      const lib = await PR.api("/api/library");
      if (lib && lib.token) PR.token = lib.token;
    } catch (_) { /* 拿不到就讓 PR.api 在 403 時再拿 */ }
  }

  async function fetchNow(id, quietWhenNone) {
    state.busy[id] = "fetch";
    render();
    try {
      await token();
      const r = await PR.api("/api/feeds/" + encodeURIComponent(id) + "/retry", { method: "POST", body: {} });
      if (r && r.feed) state.feeds = state.feeds.map((f) => (f.id === id ? r.feed : f));
      const n = (r && r.imported) || 0;
      if (r && r.feed && r.feed.error)  // 抓 feed 失敗時後端照樣回 200，原因在 feed.error
        PR.toast(esc(PR.t("抓取失敗：{reason}", { reason: r.feed.error_message || T().failed })));
      else if (n || !quietWhenNone) PR.toast(esc(n ? PR.t("匯入 {n} 則新文章。", { n }) : PR.t("沒有新文章。")));
    } catch (e) {
      PR.toast(esc(e && e.status === 409 ? T().busy : errorText(e, T().opFailed)));
    }
    delete state.busy[id];
    render();
  }

  async function remove(id) {
    const feed = state.feeds.find((f) => f.id === id);
    if (!feed) return;
    if (state.busy[id] !== "confirm") {  // 第一下只是確認：按鈕變「確定移除？」，4 秒內再按才移除
      state.busy[id] = "confirm";
      clearTimeout(confirmTimers[id]);
      confirmTimers[id] = setTimeout(() => { if (state.busy[id] === "confirm") { delete state.busy[id]; render(); } }, 4000);
      render(`[data-act="remove"][data-id="${attr(id)}"]`);
      return;
    }
    clearTimeout(confirmTimers[id]);
    delete state.busy[id];
    try {
      await token();
      await PR.api("/api/feeds/" + encodeURIComponent(id) + "/remove", { method: "POST", body: {} });
      state.feeds = state.feeds.filter((f) => f.id !== id);
      PR.toast(esc(PR.t("已移除「{title}」。已匯入的文章留在資料庫。", { title: feed.title || feed.url })));
    } catch (e) {
      PR.toast(esc(errorText(e, T().opFailed)));
    }
    render("#f-feed-url");
  }

  async function add(url) {
    url = (url || "").trim();
    if (!url) { state.error = T().needUrl; render("#f-feed-url"); return; }
    state.adding = true;
    state.error = "";
    state.url = url;
    render();
    let feed = null;
    try {
      await token();
      const r = await PR.api("/api/feeds", { method: "POST", body: { url } });
      feed = r && r.feed;
    } catch (e) {
      state.error = errorText(e, T().opFailed);
    }
    state.adding = false;
    if (!feed) { render("#f-feed-url"); return; }
    state.url = "";
    const input = PR.$("#f-feed-url");
    if (input) input.value = "";  // render() 會保留輸入框裡的字：加好了就先清掉
    state.feeds = state.feeds.concat([feed]);
    PR.toast(esc(PR.t("已加入「{title}」，正在抓最新的文章。", { title: feed.title || feed.url })));
    render("#f-feed-url");
    fetchNow(feed.id, false);  // 新加的不用等排程：馬上抓第一輪（最新的 5 則）
  }

  /* 測試用：流程函式和狀態（畫面不在時 render 什麼都不做） */
  PR.settingsFeeds.flow = { state, load, add, remove, fetchNow };

  document.addEventListener("DOMContentLoaded", () => {
    const view = PR.$("#rss-view");
    if (!view) return;
    view.addEventListener("submit", (ev) => {
      ev.preventDefault();
      if (state.adding) return;
      const input = PR.$("#f-feed-url", view);
      add(input ? input.value : "");
    });
    view.addEventListener("input", (ev) => {
      if (ev.target.id !== "f-feed-url" || !state.error) return;
      state.error = "";  // 開始改就清掉錯誤，不重畫（免得打字時游標跳掉）
      ev.target.removeAttribute("aria-invalid");
      const err = PR.$("#f-feed-err", view);
      if (err) err.textContent = "";
    });
    view.addEventListener("click", (ev) => {
      const btn = ev.target.closest("button[data-act]");
      if (!btn || btn.disabled) return;
      if (btn.dataset.act === "retry") fetchNow(btn.dataset.id, false);
      else if (btn.dataset.act === "remove") remove(btn.dataset.id);
    });
    load();
  });
})(window.PR);
