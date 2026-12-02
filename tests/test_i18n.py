"""界面语言：系统语言判断、tr 填占位符、页面注入词典，以及所有界面文字都有英文。  python -m unittest tests.test_i18n"""
import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

from easyread import i18n

ROOT = Path(__file__).resolve().parents[1]


class I18nTest(unittest.TestCase):
    def setUp(self):
        i18n.system_lang.cache_clear()

    def tearDown(self):
        i18n.system_lang.cache_clear()

    def test_system_lang_from_electron(self):
        for tag, want in (("zh-CN", "zh"), ("zh-TW", "zh-TW"), ("zh-HK", "zh-TW"), ("zh-Hant", "zh-TW"), ("en-US", "en"), ("de", "en"), ("ja", "en")):
            i18n.system_lang.cache_clear()
            with mock.patch.dict(os.environ, {"EASYREAD_SYSTEM_LANG": tag}):
                self.assertEqual(i18n.system_lang(), want, tag)

    def test_system_lang_from_env(self):
        env = {k: v for k, v in os.environ.items() if k not in ("EASYREAD_SYSTEM_LANG", "LC_ALL", "LC_MESSAGES", "LANGUAGE")}
        env["LANG"] = "de_DE.UTF-8"
        with mock.patch.dict(os.environ, env, clear=True):
            self.assertEqual(i18n.system_lang(), "en")

    def test_choice_overrides_system(self):
        with mock.patch.object(i18n, "system_lang", lambda: "zh"), mock.patch.object(i18n, "choice", lambda: "en"):
            self.assertEqual(i18n.lang(), "en")
        with mock.patch.object(i18n, "system_lang", lambda: "en"), mock.patch.object(i18n, "choice", lambda: "auto"):
            self.assertEqual(i18n.lang(), "en")

    def test_tr(self):
        fake = {"已导入 {n} 篇": "Imported {n} papers"}
        with mock.patch.object(i18n, "en_dict", lambda: fake):
            with mock.patch.object(i18n, "lang", lambda: "en"):
                self.assertEqual(i18n.tr("已导入 {n} 篇", n=3), "Imported 3 papers")
                self.assertEqual(i18n.tr("词典里没有"), "词典里没有")
            with mock.patch.object(i18n, "lang", lambda: "zh"):
                self.assertEqual(i18n.tr("已导入 {n} 篇", n=3), "已导入 3 篇")

    def test_parse_json_reports_model_output_without_json(self):
        from easyread.engines import EngineError, parse_json

        with mock.patch.object(i18n, "lang", lambda: "en"), mock.patch.object(
            i18n, "en_dict", lambda: {"模型输出里没有 JSON：{text}": "No JSON in model output: {text}"}
        ):
            with self.assertRaisesRegex(EngineError, "No JSON in model output: plain text"):
                parse_json("plain text")

        self.assertEqual(parse_json('{"translated": "ok"}'), {"translated": "ok"})

    def test_traditional_conversion_uses_taiwan_terms(self):
        with mock.patch.object(i18n, "lang", lambda: "zh-TW"):
            self.assertEqual(i18n.tr("设置、软件和文件夹"), "設定、軟體和資料夾")

    def test_traditional_text_keeps_its_words(self):
        # s2twp 會把已經是繁體的「對象、類型、項目、代碼」換成「物件、型別、專案、程式碼」，「台」換成「臺」
        if not i18n._tw_converter():
            self.skipTest("OpenCC not installed")
        for text in ("← 追蹤對象", "來源類型未提供", "拖曳各項目可調整匯出順序。", "只記錯誤代碼和固定說明",
                     "數據指標", "Crossref 登錄標題", "消息先動", "瀏覽器限制腳本", "{date}（台北時間）", "用繁體中文（臺灣用語）"):
            with self.subTest(text=text):
                self.assertEqual(i18n.tw_convert(text), text)
                self.assertEqual(i18n._tw_text(text), text)

    def test_simplified_text_still_gets_taiwan_words(self):
        if not i18n._tw_converter():
            self.skipTest("OpenCC not installed")
        self.assertEqual(i18n.tw_convert("台积电的软件项目对象"), "台積電的軟體專案物件")  # 簡體寫法照樣轉，「台」不變「臺」
        self.assertEqual(i18n.tw_convert("台风来了"), "颱風來了")
        self.assertEqual(i18n.tw_convert("国立臺灣大学"), "國立臺灣大學")  # 原文本來的「臺」不動
        self.assertEqual(len(i18n.tw_convert("对象對象类型")), len("对象對象类型"))

    def test_translation_normalize_keeps_taiwan_tai(self):
        from easyread import traditional
        if not i18n._tw_converter():
            self.skipTest("OpenCC not installed")
        data = {"blocks": [{"id": "p1", "zh": "台積電的先進封裝項目，數據來自法說會。", "sents": [[0, 9]]}]}
        traditional.normalize(data)
        self.assertEqual(data["blocks"][0]["zh"], "台積電的先進封裝項目，數據來自法說會。")
        self.assertEqual(data["blocks"][0]["sents"], [[0, 9]])

    def test_first_run_choice_defaults_to_traditional_chinese(self):
        from easyread import prefs
        env = {k: v for k, v in os.environ.items() if k != "EASYREAD_LANG"}
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(prefs, "load", lambda: {}):
            self.assertEqual(i18n.choice(), "zh-TW")

    def test_inject(self):
        page = '<html lang="zh-CN">\n<head><title>EasyRead</title></head>'
        self.assertNotIn("pr-i18n", i18n.inject(page, "zh"))
        with mock.patch.object(i18n, "en_dict", lambda: {"设置": "Settings</script>"}):
            out = i18n.inject(page, "en")
        self.assertIn('<html lang="en"', out)
        self.assertIn('id="pr-i18n"', out)
        self.assertNotIn("Settings</script>", out)  # 词典里的 < 要转义，不能提前结束 script

    def test_traditional_html_conversion_skips_scripts_and_converts_labels(self):
        page = ('<html lang="zh-CN"><head><title>设置</title></head><body>'
                '<button title="打开设置">设置</button><input placeholder="搜索文件夹">'
                '<script>const label = "设置";</script></body></html>')
        out = i18n.inject(page, "zh-TW")
        self.assertIn('<html lang="zh-TW"', out)
        self.assertIn("<title>設定</title>", out)
        self.assertIn('title="開啟設定"', out)
        self.assertIn("<button title=\"開啟設定\">設定</button>", out)
        self.assertIn('placeholder="搜尋資料夾"', out)
        self.assertIn('const label = "设置";', out)

    def test_every_ui_string_has_english(self):
        result = subprocess.run([sys.executable, str(ROOT / "scripts" / "i18n_check.py")], capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(result.returncode, 0, result.stdout[-3000:])


if __name__ == "__main__":
    unittest.main()
