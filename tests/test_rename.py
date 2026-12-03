"""Ticket 06：產品名稱改成 NewsRead；打包版不從 PaperRead 的發佈頁下載更新。資料目錄、深層連結先不動（另見 ticket 80）。"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

from easyread import updates

ROOT = Path(__file__).resolve().parents[1]


class RenameTest(unittest.TestCase):
    def test_desktop_package_is_newsread_without_an_update_feed(self):
        pkg = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
        build = pkg["build"]
        self.assertEqual(build["productName"], "NewsRead")
        self.assertNotIn("easyread", build["appId"])  # 安裝程式不會蓋掉 PaperRead；資料目錄和深層連結還共用，見 ticket 80
        self.assertIsNone(build["publish"])
        self.assertTrue(build["win"]["target"] and build["nsis"]["artifactName"].startswith("NewsRead-"))
        self.assertNotIn("PaperRead", pkg["repository"]["url"])

    def test_no_update_source_points_at_paperread(self):
        for rel in ("electron/main.cjs", "easyread/updates.py"):
            self.assertNotIn("YuriyLin/PaperRead", (ROOT / rel).read_text(encoding="utf-8"), rel)
        env = {k: v for k, v in os.environ.items() if k != "EASYREAD_UPDATE_REPOSITORY"}
        out = subprocess.run([sys.executable, "-c", "from easyread import updates; print(repr(updates.REPO))"],
                             cwd=ROOT, env=env, capture_output=True, text=True, timeout=60, check=True)
        self.assertEqual(out.stdout.strip(), "''")
        env["EASYREAD_UPDATE_REPOSITORY"] = " owner/repo \t"
        out = subprocess.run([sys.executable, "-c", "from easyread import updates; print(repr(updates.REPO))"],
                             cwd=ROOT, env=env, capture_output=True, text=True, timeout=60, check=True)
        self.assertEqual(out.stdout.strip(), "'owner/repo'")

    def test_without_a_repository_nothing_goes_to_the_network(self):
        with mock.patch.object(updates, "REPO", ""),                 mock.patch.object(updates.http, "urlopen", side_effect=AssertionError("network")) as urlopen:
            out = updates.check(force=True)
        urlopen.assert_not_called()
        self.assertFalse(out["enabled"])
        self.assertFalse(out["newer"])

    def test_window_titles(self):
        for page in ("library.html", "reader.html", "tabs.html"):
            html = (ROOT / "easyread/web" / page).read_text(encoding="utf-8")
            self.assertIn("<title>NewsRead</title>", html, page)

    def test_library_page_shows_the_newsread_brand_and_news_wording(self):  # ticket 142
        html = (ROOT / "easyread/web/library.html").read_text(encoding="utf-8")
        # 和其他新聞頁一樣是 N 標誌加 NewsRead（ticket 173，照核准的 mockup）
        self.assertIn('<span class="mark" aria-hidden="true">N</span><span class="word">NewsRead</span>', html)
        self.assertNotIn("paperread-mark.png\" width", html)
        self.assertIn('<a class="brand" href="/" aria-label="NewsRead">', html)  # 窄螢幕字標藏起來時，連結仍然有名字
        self.assertNotIn("Paper<b>Read</b>", html)
        self.assertIn('<h1 id="viewTitle">全部資料</h1>', html)  # i18n-ok 測試資料
        # 歡迎畫面、匯入論文按鈕等資料庫首頁改版（Mockup 確認後）；引用格式本來就是論文用語
        later = {"GB/T 7714 · 中文论文、学位论文", "APA · 英文论文常用"}  # i18n-ok 測試資料
        for rel in ("app.js", "detail.js", "batch.js"):
            js = (ROOT / "easyread/web/js/library" / rel).read_text(encoding="utf-8")
            keys = set(re.findall(r'PR\.t\("([^"]*)"', js))
            left = {k for k in keys - later if re.search("论文|論文|文献库|文獻庫", k)}  # i18n-ok 測試資料
            self.assertEqual(left, set(), rel)
        self.assertIn('PR.t("{n} 則"', (ROOT / "easyread/web/js/library/app.js").read_text(encoding="utf-8"))  # i18n-ok 測試資料

    def test_the_library_is_called_the_library_everywhere_it_is_named(self):  # ticket 145
        files = ["js/common/library-nav.js", "js/reader/main.js", "js/reader/panels.js", "js/library/help.js",
                 "js/library/settings-library.js", "js/library/sidebar-tree.js", "js/library/sidebar.js", "js/settings/feeds.js"]
        # 匯入說明、離線單檔版的說明屬於匯入流程改版
        later = {"拖 PDF 进窗口；或填 arXiv 编号、DOI、论文标题、论文网页（arXiv、OpenReview、ACL、NeurIPS、bioRxiv、PMC、期刊页面）或 PDF 直链。找不到公开 PDF 的，下载后拖进来。长论文可以只译正文。",  # i18n-ok 測試資料
                 "这是离线单文件版：修改只存在当前浏览器里。要把修改带回文献库，点“导出我的修改”得到一个 JSON，再运行 easyread merge。"}  # i18n-ok 測試資料
        for rel in files:
            js = (ROOT / "easyread/web" / rel).read_text(encoding="utf-8")
            keys = set(re.findall(r'PR\.t\("([^"]*)"', js)) - later
            self.assertEqual({k for k in keys if re.search(r"文献库|文獻庫|\{n\} 篇", k)}, set(), rel)  # i18n-ok 測試資料
        for page in ("reader.html", "settings.html"):
            self.assertNotRegex((ROOT / "easyread/web" / page).read_text(encoding="utf-8"), "文献库|文獻庫", page)  # i18n-ok 測試資料

    def test_desktop_shell_recognises_the_backend_ready_line(self):
        launch = (ROOT / "easyread/launch.py").read_text(encoding="utf-8")
        line = re.search(r'print\(f"(NewsRead 已啟動)：', launch)
        self.assertIsNotNone(line)
        main = (ROOT / "electron/main.cjs").read_text(encoding="utf-8")
        pattern = re.search(r"output\.match\(/(.+?)/\);", main).group(1)
        self.assertRegex("NewsRead 已啟動：http://127.0.0.1:8765", pattern.replace(r"\/", "/"))


if __name__ == "__main__":
    unittest.main()
