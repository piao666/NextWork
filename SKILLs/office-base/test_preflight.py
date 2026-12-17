#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""preflight.py 的跨平台无头浏览器探测回归（标准库 unittest，不启动浏览器）。"""
from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
if str(HERE / "scripts") not in sys.path:
    sys.path.insert(0, str(HERE / "scripts"))

import preflight  # noqa: E402

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"


class HeadlessBrowserProbeTests(unittest.TestCase):
    def test_macos_finds_chrome_absolute_binary_without_launching(self):
        with mock.patch.object(preflight.subprocess, "Popen") as popen, \
                mock.patch.object(preflight.subprocess, "run") as run:
            result = preflight._find_headless_browser(
                platform="darwin", env={}, which=lambda name: None,
                is_executable=lambda path: path == CHROME,
            )
        self.assertEqual(result, {"available": True, "name": "Google Chrome",
                                  "path": CHROME, "error": None})
        popen.assert_not_called()
        run.assert_not_called()

    def test_macos_falls_through_non_executable_chrome_to_chromium(self):
        chromium = "/Applications/Chromium.app/Contents/MacOS/Chromium"
        result = preflight._find_headless_browser(
            platform="darwin", env={}, which=lambda name: None,
            is_executable=lambda path: path == chromium,
        )
        self.assertEqual(result["name"], "Chromium")
        self.assertEqual(result["path"], chromium)

    def test_linux_resolves_chromium_from_path(self):
        result = preflight._find_headless_browser(
            platform="linux", env={},
            which=lambda name: "/usr/bin/chromium" if name == "chromium" else None,
            is_executable=lambda path: path == "/usr/bin/chromium",
        )
        self.assertTrue(result["available"])
        self.assertEqual(result["path"], "/usr/bin/chromium")

    def test_windows_uses_edge_install_path_and_keeps_msedge(self):
        env = {"ProgramFiles(x86)": r"D:\Apps(x86)", "ProgramFiles": r"D:\Apps",
               "LOCALAPPDATA": r"C:\Users\tester\AppData\Local"}
        edge = r"D:\Apps(x86)\Microsoft\Edge\Application\msedge.exe"
        with mock.patch.object(preflight, "_find_headless_browser",
                               return_value={"available": True, "name": "Microsoft Edge",
                                             "path": edge, "error": None}), \
                mock.patch.object(preflight, "_which_with_fallbacks",
                                  return_value={"available": True, "path": "msedge"}):
            out = preflight.probe_system(1.0)
        self.assertEqual(out["headless_browser"]["path"], edge)
        self.assertIn("msedge", out)
        specs = preflight._headless_browser_specs("win32", env)
        self.assertIn(edge, specs[0][2])
        chrome_local = env["LOCALAPPDATA"] + r"\Google\Chrome\Application\chrome.exe"
        self.assertIn(chrome_local, specs[1][2])

    def test_reports_unavailable_when_no_supported_cli_exists(self):
        result = preflight._find_headless_browser(
            platform="linux", env={}, which=lambda name: None,
            is_executable=lambda path: False,
        )
        self.assertFalse(result["available"])
        self.assertIsNone(result["path"])
        self.assertIsNone(result["name"])
        self.assertTrue(result["error"])

    def test_executable_check_rejects_plain_file(self):
        with tempfile.TemporaryDirectory() as td:
            plain = Path(td) / "chrome"
            plain.write_text("not a binary", encoding="utf-8")
            self.assertFalse(preflight._is_executable_file(str(plain)))
            os.chmod(plain, 0o755)
            self.assertTrue(preflight._is_executable_file(str(plain)))


if __name__ == "__main__":
    unittest.main()
