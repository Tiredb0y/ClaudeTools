"""Build entrypoint and no-pi startup checks; no real install/account changes."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PROJECT = ROOT.parent
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
POWERSHELL = Path(os.environ.get("SystemRoot", "C:/Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"


class BuildTests(unittest.TestCase):
    @unittest.skipUnless(sys.platform == "win32", "Windows build entrypoint")
    def test_powershell_builder_parses(self):
        script = "$tokens=$null;$errors=$null;[void][System.Management.Automation.Language.Parser]::ParseFile($env:PI_CHATS_PS_FILE,[ref]$tokens,[ref]$errors);if($errors.Count){$errors|ForEach-Object {$_.Message};exit 1};exit 0"
        result = subprocess.run([str(POWERSHELL), "-NoProfile", "-NonInteractive", "-Command", script], env=dict(os.environ, PI_CHATS_PS_FILE=str(PROJECT / "build.ps1")), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=15, creationflags=NO_WINDOW)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    @unittest.skipUnless(sys.platform == "win32", "Windows Python discovery")
    def test_reuses_python_in_persian_and_quoted_directory(self):
        with tempfile.TemporaryDirectory(prefix="Pi Chats Python سورس O'Brien ") as directory:
            runtime = Path(directory) / "venv"
            subprocess.run([sys.executable, "-m", "venv", "--without-pip", str(runtime)], check=True, capture_output=True, timeout=15, creationflags=NO_WINDOW)
            python = runtime / "Scripts/python.exe"
            script = "[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding $false;$OutputEncoding=[Console]::OutputEncoding;$tokens=$null;$errors=$null;$tree=[System.Management.Automation.Language.Parser]::ParseFile($env:PI_CHATS_PS_FILE,[ref]$tokens,[ref]$errors);$probe=$tree.Find({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Find-UsablePython'},$true);Invoke-Expression $probe.Extent.Text;$found=Find-UsablePython $env:PI_CHATS_TEST_PYTHON;if($found -ne $env:PI_CHATS_TEST_PYTHON){exit 1};exit 0"
            env = dict(os.environ, PI_CHATS_PS_FILE=str(PROJECT / "build.ps1"), PI_CHATS_TEST_PYTHON=str(python), PYTHONUTF8="0")
            result = subprocess.run([str(POWERSHELL), "-NoProfile", "-NonInteractive", "-Command", script], env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=15, creationflags=NO_WINDOW)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    @unittest.skipUnless(sys.platform == "win32", "Windows batch entrypoint")
    def test_failed_build_returns_error_without_downloading_python(self):
        with tempfile.TemporaryDirectory(prefix="Pi Chats build O'Brien سورس ") as directory:
            root = Path(directory)
            for name in ["build.bat", "build.ps1", "requirements-build.txt"]:
                shutil.copyfile(PROJECT / name, root / name)
            missing = root / "missing-python.exe"
            env = dict(os.environ, PI_CHATS_BUILD_PYTHON=str(missing), PI_CHATS_BUILD_NO_PAUSE="1", PYTHONUTF8="1")
            command = '"' + os.environ.get("ComSpec", "C:/Windows/System32/cmd.exe") + '" /d /s /c ""' + str(root / "build.bat") + '""'
            result = subprocess.run(command, cwd=root, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20, creationflags=NO_WINDOW)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("PI_CHATS_BUILD_PYTHON", result.stdout + result.stderr)
            self.assertFalse((root / "dist/Pi Chats.exe").exists())
            self.assertFalse((root / ".build/python-3.14.8-amd64.exe").exists())

    def test_gui_smoke_test_requires_neither_pi_nor_node(self):
        with tempfile.TemporaryDirectory(prefix="PiChats-source-smoke-") as directory:
            report = Path(directory) / "result.json"
            env = dict(os.environ, QT_QPA_PLATFORM="offscreen", PYTHONUTF8="1")
            result = subprocess.run([sys.executable, str(ROOT / "main.py"), "--smoke-test", str(report)], env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20, creationflags=NO_WINDOW)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            value = json.loads(report.read_text(encoding="utf-8"))
            for field in ["success", "piAbsent", "nodeAbsent", "nativeWindow", "installationManager", "fullUninstallKeepsChatsAndApi"]:
                self.assertTrue(value.get(field), field)


if __name__ == "__main__":
    unittest.main()
